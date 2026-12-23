//! Checks the reference against separately written arithmetic and its stated bounds.

use noise_reference::{
    Comparison, RESULT_BYTES, cell_hash, evaluate, fbm5, gradient_noise, pcg3d, probe_points,
    worley_f1_squared,
};
use proptest::prelude::*;

/// pcg3d again, with exact integers reduced modulo 2^32 instead of wrapping operations.
fn pcg3d_exact(input: [u32; 3]) -> [u32; 3] {
    const M: u128 = 1 << 32;
    let [mut x, mut y, mut z] = input.map(|v| (u128::from(v) * 1_664_525 + 1_013_904_223) % M);
    let mix = |x: &mut u128, y: &mut u128, z: &mut u128| {
        *x = (*x + *y * *z) % M;
        *y = (*y + *z * *x) % M;
        *z = (*z + *x * *y) % M;
    };
    mix(&mut x, &mut y, &mut z);
    for v in [&mut x, &mut y, &mut z] {
        *v ^= *v / 65_536;
    }
    mix(&mut x, &mut y, &mut z);
    [x, y, z].map(|v| u32::try_from(v).expect("below 2^32"))
}

/// The nearest feature point among 7 by 7 cells, in f64.
fn nearest_exact(x: f32, y: f32) -> f64 {
    let (x, y) = (f64::from(x), f64::from(y));
    let jitter = |v: u32| f64::from(v >> 8) / 16_777_216.0;
    let mut best = f64::INFINITY;
    for row in -3..=3 {
        for column in -3..=3 {
            #[allow(clippy::cast_possible_truncation)]
            let cell = [x.floor() as i32 + column, y.floor() as i32 + row];
            let hash = pcg3d_exact([cell[0].cast_unsigned(), cell[1].cast_unsigned(), 202]);
            let dx = f64::from(cell[0]) + jitter(hash[0]) - x;
            let dy = f64::from(cell[1]) + jitter(hash[1]) - y;
            best = best.min(dx * dx + dy * dy);
        }
    }
    best
}

fn encode(points: &[f32]) -> Vec<u8> {
    points
        .as_chunks::<2>()
        .0
        .iter()
        .flat_map(|&[x, y]| {
            let (hash, values) = evaluate(x, y);
            let mut bytes = hash.to_ne_bytes().to_vec();
            bytes.extend(values.iter().flat_map(|value| value.to_ne_bytes()));
            bytes.resize(RESULT_BYTES, 0);
            bytes
        })
        .collect()
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 2000, ..ProptestConfig::default() })]

    #[test]
    fn the_hash_matches_exact_integer_arithmetic(input in any::<[u32; 3]>()) {
        prop_assert_eq!(pcg3d(input), pcg3d_exact(input));
    }

    #[test]
    fn noise_is_zero_on_the_lattice_and_bounded_between(
        cell in any::<[i16; 2]>(), x in -500.0_f32..500.0, y in -500.0_f32..500.0, salt in any::<u32>(),
    ) {
        let corner = gradient_noise(f32::from(cell[0]), f32::from(cell[1]), salt);
        prop_assert!(corner.abs() < f32::EPSILON);
        prop_assert!(gradient_noise(x, y, salt).abs() <= 1.0);
        prop_assert!(fbm5(x, y).abs() <= 0.96875);
    }

    #[test]
    fn noise_has_no_seam_between_cells(cell in -200_i16..200, y in -200.0_f32..200.0, salt in any::<u32>()) {
        let edge = f32::from(cell);
        let step = gradient_noise(edge - 1e-3, y, salt) - gradient_noise(edge + 1e-3, y, salt);
        prop_assert!(step.abs() < 0.01, "jumps by {}", step);
    }

    #[test]
    fn nine_cells_contain_the_nearest_point(x in -200.0_f32..200.0, y in -200.0_f32..200.0) {
        let error = f64::from(worley_f1_squared(x, y)) - nearest_exact(x, y);
        prop_assert!(error.abs() < 1e-3, "off by {}", error);
    }

    #[test]
    fn one_wrong_bit_is_counted_once(index in 0_usize..64, bit in 0_u8..32, function in 0_usize..5) {
        let points = probe_points(64);
        let mut bytes = encode(&points);
        let exact = Comparison::of(&points, &bytes);
        prop_assert_eq!((exact.hash_identical, exact.identical), (64, [64; 4]));

        let at = index * RESULT_BYTES + function * 4;
        let word = u32::from_ne_bytes(bytes[at..at + 4].try_into().expect("4 bytes")) ^ (1 << bit);
        bytes[at..at + 4].copy_from_slice(&word.to_ne_bytes());
        let changed = Comparison::of(&points, &bytes);
        let mut expected = [64; 5];
        expected[function] = 63;
        prop_assert_eq!(changed.hash_identical, expected[0]);
        prop_assert_eq!(&changed.identical[..], &expected[1..]);
    }
}

#[test]
fn neighbouring_cells_do_not_share_hashes() {
    let mut hashes: Vec<u32> = (-64..64)
        .flat_map(|x| (-64..64).map(move |y| cell_hash(x, y, 0)))
        .collect();
    hashes.sort_unstable();
    hashes.dedup();
    assert!(
        hashes.len() > 16_380,
        "only {} distinct hashes",
        hashes.len()
    );
}
