// Coefficients describe the work and text length of a whole mapped range.
// The components multiply item count, total item digits and total index digits.
struct TextPlan {
    endpoints: usize,
    literal_bytes: usize,
    width: [usize; 3],
    work: [usize; 3],
}

// Every zero-based index fits in four digits under Tavi's list limit.
// The common case needs only two pairs and writes straight into the join
// buffer. Range values can be larger, so keep full-width formatting too.
#[inline(always)]
fn append_decimal(out: &mut String, n: i64) {
    use std::fmt::Write;
    const PAIRS: &str = concat!(
        "0001020304050607080910111213141516171819",
        "2021222324252627282930313233343536373839",
        "4041424344454647484950515253545556575859",
        "6061626364656667686970717273747576777879",
        "8081828384858687888990919293949596979899",
    );
    if n < 0 {
        out.push('-');
    }
    let magnitude = n.unsigned_abs();
    if magnitude >= 10_000 {
        write!(out, "{magnitude}").unwrap();
        return;
    }
    let x = magnitude as u32;
    let (hi, lo) = (x / 100, x % 100);
    let pair = |out: &mut String, digits: u32| {
        let start = (digits * 2) as usize;
        out.push_str(&PAIRS[start..start + 2]);
    };
    if hi >= 10 {
        pair(out, hi);
    } else if hi > 0 {
        out.push(char::from(b'0' + hi as u8));
    } else if lo < 10 {
        out.push(char::from(b'0' + lo as u8));
        return;
    }
    pair(out, lo);
}

// Cumulative character count through n, using zero as the origin. Subtraction
// gives the inclusive width even for a range crossing zero. Signed arithmetic
// fits in i64 because Tavi restricts the endpoints to safe integers.
fn decimal_prefix(n: i64) -> i64 {
    let magnitude = if n < 0 { -n - 1 } else { n };
    let mut digits = magnitude;
    let mut threshold = 10;
    while threshold <= magnitude {
        digits += magnitude - threshold + 1;
        threshold *= 10;
    }
    if n < 0 {
        -(digits + magnitude) // Include the minus signs.
    } else {
        digits + 1 // Include zero.
    }
}

fn join_range_text(
    rt: &mut Runtime,
    peak: usize,
    start: f64,
    end: f64,
    separator: &str,
    plan: TextPlan,
    append: impl Fn(&mut String, i64, i64),
) -> Option<V> {
    let safe = |x: f64| x.trunc() == x && x.abs() <= 9_007_199_254_740_991.0;
    if peak > 256 || !safe(start) || !safe(end) || (start - end).abs() >= 10_000.0 {
        return None;
    }
    let (a, b) = (start as i64, end as i64);
    let n = (a - b).unsigned_abs() as usize + 1;
    let sep = utf16_len(separator);
    if sep > 65_536 {
        return None;
    }
    let digits = (decimal_prefix(a.max(b)) - decimal_prefix(a.min(b) - 1)) as usize;
    let indices = decimal_prefix(n as i64 - 1) as usize;
    let total = |[fixed, it, index]: [usize; 3]| fixed * n + it * digits + index * indices;
    let mapped = total(plan.width);
    let list_size = 1 + n + mapped;
    let joined = mapped + (n - 1) * sep;
    // Concatenation and ASCII conversion never shrink an intermediate value.
    // The total bounds every string produced in the body.
    if list_size > 100_000 || joined > 65_536 {
        return None;
    }
    let range = 1 + plan.endpoints + (1 + n);
    let map = 1 + total(plan.work) + list_size;
    let join = 1 + (1 + sep) + n + list_size + joined;
    // If any check could fail, re-enter ordinary code with an untouched meter.
    // That path reports the first failing expression in source evaluation order.
    rt.left = rt.left.checked_sub(range + map + join)?;

    let capacity =
        joined + n * (plan.literal_bytes - plan.width[0]) + (n - 1) * (separator.len() - sep);
    let mut value = String::with_capacity(capacity);
    let step = if a <= b { 1 } else { -1 };
    for index in 0..n {
        if index != 0 {
            value.push_str(separator);
        }
        append(&mut value, a + step * index as i64, index as i64);
    }
    debug_assert_eq!(value.len(), capacity);
    Some(V::Str(Rc::new(Text {
        value,
        units: joined,
    })))
}
