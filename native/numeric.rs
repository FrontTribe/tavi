// Numeric pipelines keep a packed buffer until a dynamic operation needs a V.
// Each stage is eager and pays the same item and container costs as a V list.

// Sum a degree-at-most-two polynomial using its first two forward
// differences. Evaluate only real items, including on short or empty ranges.
// With at most 10,000 terms, each bounded by 2^53, even the products before
// cancellation fit comfortably in i128.
#[inline]
fn series_sum(size: usize, term: impl Fn(i128) -> i128) -> i128 {
    if size == 0 {
        return 0;
    }
    let a = term(0);
    if size == 1 {
        return a;
    }
    let b = term(1);
    if size == 2 {
        return a + b;
    }
    let c = term(2);
    let n = size as i128;
    let pairs = n * (n - 1) / 2;
    let triples = pairs * (n - 2) / 3;
    n * a + pairs * (b - a) + triples * (c - 2 * b + a)
}

// The caller checks for a zero divisor. Exact integers can use hardware
// remainder without a floating-point library call. Keep the dividend's sign
// for negative zero and fall back for fractions and large magnitudes.
#[inline(always)]
fn remainder(x: f64, y: f64) -> f64 {
    let safe = |n: f64| n.abs() <= 9_007_199_254_740_991.0 && n.trunc() == n;
    if safe(x) && safe(y) {
        ((x as i64 % y as i64) as f64).copysign(x)
    } else {
        x % y
    }
}

#[inline]
fn finish_numbers(rt: &mut Runtime, p: Loc, xs: Vec<f64>) -> R<Vec<f64>> {
    if xs.len() > 10_000 {
        return Err(err(p, "A list can have at most 10,000 items."));
    }
    rt.spend(p, xs.len() + 1)?;
    Ok(xs)
}

fn numeric_literals(rt: &mut Runtime, p: Loc, depth: usize, items: &[(f64, Loc)]) -> R<Vec<f64>> {
    let mut xs = Vec::with_capacity(items.len());
    for &(x, loc) in items {
        enter(rt, loc, depth)?;
        xs.push(x);
    }
    finish_numbers(rt, p, xs)
}

fn number_range(rt: &mut Runtime, p: Loc, a: f64, b: f64) -> R<Vec<f64>> {
    integer(p, b)?;
    integer(p, a)?;
    let delta = (b - a).abs();
    if delta >= 10_000.0 {
        return Err(err(p, "A range can have at most 10,000 items."));
    }
    let xs = (0..=delta as usize)
        .map(|i| if b < a { a - i as f64 } else { a + i as f64 })
        .collect();
    finish_numbers(rt, p, xs)
}

fn numeric_sum(rt: &mut Runtime, p: Loc, xs: &[f64]) -> R<f64> {
    rt.spend(p, xs.len())?;
    xs.iter().try_fold(0.0, |sum, x| checked(p, sum + x))
}

fn numeric_slice(rt: &mut Runtime, p: Loc, mut xs: Vec<f64>, n: f64, take: bool) -> R<Vec<f64>> {
    rt.spend(p, xs.len())?;
    if integer(p, n)? < 0.0 {
        return Err(err(p, "Count must be nonnegative."));
    }
    let count = (n as usize).min(xs.len());
    if take {
        xs.truncate(count);
    } else {
        xs.drain(..count);
    }
    finish_numbers(rt, p, xs)
}

#[inline(always)]
fn enter(rt: &mut Runtime, p: Loc, depth: usize) -> R<()> {
    rt.spend(p, 1)?;
    if depth > 256 {
        return Err(err(
            p,
            "Nesting limit reached. Check for runaway recursion.",
        ));
    }
    Ok(())
}
