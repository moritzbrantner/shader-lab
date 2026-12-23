//! Texture reads per pixel of every sampling strategy in `shaders/sampling-cost.wgsl`.
//!
//! The count follows the shader's control flow after the `VARIANT` constant is set, so it
//! needs no GPU and is the same on every machine. Where a branch depends on the pixel, the
//! more expensive side counts, so each number is an upper bound.

use naga::{
    BinaryOperator, Block, Expression, Function, Handle, Literal, Module, Statement, SwitchValue,
};

const SHADER: &str = include_str!("../shaders/sampling-cost.wgsl");
const VARIANTS: u32 = 11;

/// Values known before the shader runs: the function's constant arguments.
type Arguments = Vec<Option<Literal>>;

fn known(
    module: &Module,
    function: &Function,
    arguments: &Arguments,
    value: Handle<Expression>,
) -> Option<Literal> {
    match function.expressions[value] {
        Expression::Literal(literal) => Some(literal),
        Expression::Constant(constant) => {
            match module.global_expressions[module.constants[constant].init] {
                Expression::Literal(literal) => Some(literal),
                _ => None,
            }
        }
        Expression::FunctionArgument(index) => arguments[index as usize],
        Expression::Binary {
            op: BinaryOperator::Equal,
            left,
            right,
        } => {
            let left = known(module, function, arguments, left)?;
            Some(Literal::Bool(
                left == known(module, function, arguments, right)?,
            ))
        }
        _ => None,
    }
}

/// Reads along the most expensive path, and whether every path ends in a return.
fn reads(
    module: &Module,
    function: &Function,
    arguments: &Arguments,
    block: &Block,
) -> (u32, bool) {
    let inside = |block: &Block| reads(module, function, arguments, block);
    let value = |handle| known(module, function, arguments, handle);
    let either = |a: (u32, bool), b: (u32, bool)| (a.0.max(b.0), a.1 && b.1);
    let mut total = 0;
    for statement in block {
        let (count, returned) = match statement {
            Statement::Emit(range) => {
                let samples = range.clone().filter(|&handle| {
                    matches!(function.expressions[handle], Expression::ImageSample { .. })
                });
                (
                    u32::try_from(samples.count()).expect("few expressions"),
                    false,
                )
            }
            Statement::Block(block) => inside(block),
            Statement::If {
                condition,
                accept,
                reject,
            } => match value(*condition) {
                Some(Literal::Bool(true)) => inside(accept),
                Some(Literal::Bool(false)) => inside(reject),
                _ => either(inside(accept), inside(reject)),
            },
            Statement::Switch { selector, cases } => {
                let chosen = match value(*selector) {
                    Some(Literal::U32(value)) => Some(SwitchValue::U32(value)),
                    Some(Literal::I32(value)) => Some(SwitchValue::I32(value)),
                    _ => None,
                };
                assert!(cases.iter().all(|case| !case.fall_through));
                let case = |wanted| cases.iter().find(|case| case.value == wanted);
                match chosen {
                    Some(chosen) => case(chosen)
                        .or_else(|| case(SwitchValue::Default))
                        .map_or((0, false), |case| inside(&case.body)),
                    None => cases
                        .iter()
                        .map(|case| inside(&case.body))
                        .reduce(either)
                        .unwrap_or((0, false)),
                }
            }
            Statement::Loop {
                body, continuing, ..
            } => {
                let count = inside(body).0 + inside(continuing).0;
                assert_eq!(count, 0, "reads inside a loop need a trip count");
                (0, false)
            }
            Statement::Call {
                function: callee,
                arguments: passed,
                ..
            } => {
                let callee = &module.functions[*callee];
                let passed = passed.iter().map(|&argument| value(argument)).collect();
                (reads(module, callee, &passed, &callee.body).0, false)
            }
            Statement::Return { .. } => (0, true),
            _ => (0, false),
        };
        total += count;
        if returned {
            return (total, true);
        }
    }
    (total, false)
}

fn texture_reads(module: &Module, info: &naga::valid::ModuleInfo, variant: u32) -> u32 {
    let constants = [("VARIANT".to_owned(), f64::from(variant))]
        .into_iter()
        .collect();
    let (module, _) = naga::back::pipeline_constants::process_overrides(
        module,
        info,
        Some((naga::ShaderStage::Fragment, "fs")),
        &constants,
    )
    .expect("VARIANT is the only override");
    let entry = module
        .entry_points
        .iter()
        .find(|entry| entry.name == "fs")
        .expect("fragment entry point");
    let arguments = vec![None; entry.function.arguments.len()];
    reads(&module, &entry.function, &arguments, &entry.function.body).0
}

fn main() {
    let module = naga::front::wgsl::parse_str(SHADER).expect("shader parses");
    let info = naga::valid::Validator::new(
        naga::valid::ValidationFlags::all(),
        naga::valid::Capabilities::all(),
    )
    .validate(&module)
    .expect("shader validates");
    let rows: Vec<String> = (0..VARIANTS)
        .map(|variant| {
            let reads = texture_reads(&module, &info, variant);
            format!("  {{ \"variant\": {variant}, \"texture_reads\": {reads} }}")
        })
        .collect();
    println!("[\n{}\n]", rows.join(",\n"));
}
