// Tavi's native value representation and checked operations. This file is
// included in each generated program. All state belongs to one run.
use std::collections::BTreeMap;
use std::rc::Rc;

type Loc = (usize, usize);
type R<T> = Result<T, Error>;

#[derive(Debug)]
struct Error {
    pub line: usize,
    pub column: usize,
    pub message: String,
}

#[cold]
#[inline(never)]
fn err((line, column): Loc, message: impl Into<String>) -> Error {
    Error {
        line,
        column,
        message: message.into(),
    }
}

#[inline(always)]
fn checked(loc: Loc, n: f64) -> R<f64> {
    if n.is_finite() {
        Ok(n)
    } else {
        Err(err(loc, "Result is outside the finite number range."))
    }
}

#[inline]
fn integer(loc: Loc, n: f64) -> R<f64> {
    if n.abs() <= 9_007_199_254_740_991.0 && n.trunc() == n {
        Ok(n)
    } else {
        Err(err(loc, "Expected a safe integer."))
    }
}

// Math.round breaks ties toward positive infinity and preserves negative zero.
fn js_round(n: f64) -> f64 {
    let lo = n.floor();
    let result = if n - lo >= 0.5 { lo + 1.0 } else { lo };
    result.copysign(n)
}

fn utf16_len(s: &str) -> usize {
    if s.is_ascii() {
        s.len()
    } else {
        s.encode_utf16().count()
    }
}

#[derive(Clone, Debug, PartialEq)]
enum V {
    Num(f64),
    Bool(bool),
    Null,
    Str(Rc<Text>),
    List(Rc<List>),
    Record(Rc<Record>),
    Void,
}

#[derive(Clone, Debug, PartialEq)]
struct Text {
    value: String,
    units: usize,
}

#[derive(Debug, PartialEq)]
struct List {
    values: Vec<V>,
    size: usize,
    height: usize,
}

#[derive(Debug, PartialEq)]
struct Record {
    fields: BTreeMap<String, V>,
    size: usize,
    height: usize,
}

impl Record {
    // Rust strings normally compare in UTF-8 order. The other targets
    // order keys by UTF-16 code unit, including supplementary characters.
    fn ordered(&self) -> Vec<(&String, &V)> {
        let mut fields: Vec<_> = self.fields.iter().collect();
        fields.sort_unstable_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
        fields
    }
}

type Schemas = &'static [(&'static str, &'static [(&'static str, &'static str)])];

impl V {
    fn num(&self, loc: Loc) -> R<f64> {
        match self {
            Self::Num(n) => checked(loc, *n),
            _ => Err(err(loc, "Expected a number.")),
        }
    }

    fn integer(&self, loc: Loc) -> R<f64> {
        match self {
            Self::Num(n) => integer(loc, *n),
            _ => Err(err(loc, "Expected a safe integer.")),
        }
    }

    fn boolean(&self, loc: Loc) -> R<bool> {
        match self {
            Self::Bool(b) => Ok(*b),
            _ => Err(err(loc, "Expected true or false.")),
        }
    }

    fn text(&self, loc: Loc) -> R<&Text> {
        match self {
            Self::Str(s) => Ok(s),
            _ => Err(err(loc, "Expected text.")),
        }
    }

    fn items(&self, loc: Loc) -> R<&[V]> {
        match self {
            Self::List(list) => Ok(&list.values),
            _ => Err(err(loc, "Expected a list.")),
        }
    }

    fn record(&self, loc: Loc) -> R<&Record> {
        match self {
            Self::Record(record) => Ok(record),
            _ => Err(err(loc, "Expected a record.")),
        }
    }

    fn matches_type(&self, ty: &str, schemas: Schemas) -> bool {
        match ty {
            "Number" => matches!(self, Self::Num(_)),
            "Bool" => matches!(self, Self::Bool(_)),
            "Text" => matches!(self, Self::Str(_)),
            "Null" => matches!(self, Self::Null),
            "Record" => matches!(self, Self::Record(_)),
            "List" => matches!(self, Self::List(_)),
            _ if ty.starts_with('[') => {
                let inner = &ty[1..ty.len() - 1];
                matches!(self, Self::List(xs) if xs.values.iter().all(|v| v.matches_type(inner, schemas)))
            }
            _ => {
                let Self::Record(r) = self else {
                    return false;
                };
                let Ok(i) = schemas.binary_search_by_key(&ty, |s| s.0) else {
                    return false;
                };
                let fields = schemas[i].1;
                r.fields.len() == fields.len()
                    && fields.iter().all(|&(key, inner)| {
                        r.fields
                            .get(key)
                            .is_some_and(|v| v.matches_type(inner, schemas))
                    })
            }
        }
    }

    fn height(&self) -> usize {
        match self {
            Self::List(list) => list.height,
            Self::Record(record) => record.height,
            _ => 0,
        }
    }

    fn size(&self) -> usize {
        match self {
            Self::Str(s) => s.units + 1,
            Self::List(list) => list.size,
            Self::Record(record) => record.size,
            _ => 1,
        }
    }

    fn format(&self) -> String {
        if let Self::Num(n) = self {
            return format_number(*n);
        }
        let mut out = String::new();
        self.write_to(&mut out, false);
        out
    }

    fn write_to(&self, out: &mut String, nested: bool) {
        match self {
            Self::Void => out.push_str("undefined"),
            Self::Null => out.push_str("null"),
            Self::Num(n) => out.push_str(&format_number(*n)),
            Self::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
            Self::Str(s) if nested => quote(out, &s.value),
            Self::Str(s) => out.push_str(&s.value),
            Self::Record(r) => {
                out.push('{');
                for (i, (key, item)) in r.ordered().iter().enumerate() {
                    if i != 0 {
                        out.push_str(", ");
                    }
                    quote(out, key);
                    out.push_str(": ");
                    item.write_to(out, true);
                }
                out.push('}');
            }
            Self::List(list) => {
                out.push('[');
                for (i, item) in list.values.iter().enumerate() {
                    if i != 0 {
                        out.push_str(", ");
                    }
                    item.write_to(out, true);
                }
                out.push(']');
            }
        }
    }
}

// Both hosts use shortest round-tripping decimals. Rust's shortest formatter
// can round a decimal tie upward where JS chooses the even final digit.
// Reformat those cases at the same precision with ties-to-even rounding.
fn format_number(n: f64) -> String {
    if n.abs() <= 9_007_199_254_740_991.0 && n.trunc() == n {
        return (n as i64).to_string();
    }
    let scientific = !(1e-6..1e21).contains(&n.abs());
    let mut repr = if scientific {
        format!("{n:e}")
    } else {
        n.to_string()
    };
    let (mantissa, exponent) = match repr.split_once('e') {
        Some((m, e)) => (m, e.parse::<i32>().unwrap()),
        None => (repr.as_str(), 0),
    };
    let precision = mantissa.split_once('.').map_or(0, |(_, f)| f.len());
    let digits = precision as i32 - exponent;
    // n * 10^digits is a half-integer exactly when its reduced binary
    // denominator has one more factor of two than the decimal multiplier.
    let bits = n.abs().to_bits();
    let binary_places =
        1075 - ((bits >> 52) as i32).max(1) - (bits | (1 << 52)).trailing_zeros() as i32;
    if digits > 0 && binary_places == digits + 1 {
        let even = if scientific {
            format!("{n:.precision$e}")
        } else {
            format!("{n:.precision$}")
        };
        if even.parse::<f64>() == Ok(n) {
            repr = even;
        }
    }
    if exponent > 0 {
        repr.insert(repr.find('e').unwrap() + 1, '+');
    }
    repr
}

fn quote(out: &mut String, s: &str) {
    use std::fmt::Write;
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\0'..='\u{1f}' => write!(out, "\\u{:04x}", c as u32).unwrap(),
            _ => out.push(c),
        }
    }
    out.push('"');
}

struct Runtime {
    left: usize,
    output_size: usize,
    pub output: Vec<String>,
}

impl Runtime {
    fn new() -> Self {
        Self {
            left: 2_000_000,
            output_size: 0,
            output: Vec::new(),
        }
    }

    #[inline(always)]
    fn spend(&mut self, loc: Loc, units: usize) -> R<()> {
        if units > self.left {
            return Err(err(loc, "Execution limit reached. Try a smaller input."));
        }
        self.left -= units;
        Ok(())
    }

    fn show(&mut self, loc: Loc, value: &V) -> R<()> {
        let line = value.format();
        self.output_size += utf16_len(&line) + 1;
        if self.output_size > 200_000 {
            return Err(err(loc, "Output exceeds 200,000 characters."));
        }
        self.output.push(line);
        Ok(())
    }

    fn string(&mut self, loc: Loc, value: String) -> R<V> {
        let units = utf16_len(&value);
        self.finish_string(loc, Rc::new(Text { value, units }))
    }

    fn finish_string(&mut self, loc: Loc, text: Rc<Text>) -> R<V> {
        if text.units > 65_536 {
            return Err(err(loc, "Text exceeds 65,536 characters."));
        }
        self.spend(loc, text.units)?;
        Ok(V::Str(text))
    }

    // The numeric path has already checked and charged this flat list.
    fn pack(&self, numbers: Vec<f64>) -> V {
        V::List(Rc::new(List {
            size: numbers.len() + 1,
            height: 1,
            values: numbers.into_iter().map(V::Num).collect(),
        }))
    }

    fn list(&mut self, loc: Loc, values: Vec<V>) -> R<V> {
        if values.len() > 10_000 {
            return Err(err(loc, "A list can have at most 10,000 items."));
        }
        let (mut size, mut height) = (1, 1);
        for item in &values {
            size += item.size();
            height = height.max(item.height() + 1);
        }
        if size > 100_000 || height > 64 {
            return Err(err(loc, "This list is too large or deeply nested."));
        }
        self.spend(loc, size)?;
        Ok(V::List(Rc::new(List {
            values,
            size,
            height,
        })))
    }

    fn dictionary(&mut self, loc: Loc, fields: BTreeMap<String, V>) -> R<V> {
        if fields.len() > 10_000 {
            return Err(err(loc, "A record can have at most 10,000 fields."));
        }
        let (mut size, mut height) = (1, 1);
        for (key, value) in &fields {
            let units = utf16_len(key);
            if units > 65_536 {
                return Err(err(loc, "Text exceeds 65,536 characters."));
            }
            size += 1 + units + value.size();
            height = height.max(1 + value.height());
        }
        if size > 100_000 || height > 64 {
            return Err(err(loc, "This record is too large or deeply nested."));
        }
        self.spend(loc, size)?;
        Ok(V::Record(Rc::new(Record {
            fields,
            size,
            height,
        })))
    }

    fn check(&mut self, loc: Loc, v: &V, ty: &str, name: &str, schemas: Schemas) -> R<()> {
        self.spend(loc, v.size())?;
        if !v.matches_type(ty, schemas) {
            return Err(err(loc, format!("Expected {ty} for \"{name}\".")));
        }
        Ok(())
    }

    fn put(&mut self, loc: Loc, target: &V, key: &V, value: V) -> R<V> {
        let r = target.record(loc)?;
        let key = &key.text(loc)?.value;
        let mut fields = r.fields.clone();
        fields.insert(key.clone(), value);
        self.dictionary(loc, fields)
    }

    fn lookup(&mut self, loc: Loc, target: &V, key: &V) -> R<V> {
        if let V::Record(record) = target {
            let key = &key.text(loc)?.value;
            return record.fields.get(key).cloned().ok_or_else(|| {
                let mut reason = String::from("Missing field ");
                quote(&mut reason, key);
                reason.push('.');
                err(loc, reason)
            });
        }
        let index = key.integer(loc)?;
        let i = if index < 0.0 {
            usize::MAX
        } else {
            index as usize
        };
        let found = if let V::Str(s) = target {
            // Indexing charges the input's UTF-16 length, then indexes by scalar.
            self.spend(loc, s.units)?;
            if i >= s.units {
                None
            } else {
                s.value.chars().nth(i).map(|c| {
                    V::Str(Rc::new(Text {
                        value: c.to_string(),
                        units: c.len_utf16(),
                    }))
                })
            }
        } else {
            target.items(loc)?.get(i).cloned()
        };
        found.ok_or_else(|| err(loc, format!("Index {} is out of bounds.", index as i64)))
    }

    fn binary(&mut self, loc: Loc, op: &str, a: V, b: V) -> R<V> {
        match op {
            "==" | "!=" => {
                self.spend(loc, a.size() + b.size())?;
                return Ok(V::Bool((a == b) == (op == "==")));
            }
            "+" => match a {
                V::Str(mut s) => {
                    // Reuse temporary buffers. Named and shared values stay immutable.
                    let suffix = b.text(loc)?;
                    let joined = Rc::make_mut(&mut s);
                    joined.value.push_str(&suffix.value);
                    joined.units += suffix.units;
                    return self.finish_string(loc, s);
                }
                V::List(list) => {
                    let mut joined = list.values.clone();
                    joined.extend_from_slice(b.items(loc)?);
                    return self.list(loc, joined);
                }
                _ => {}
            },
            ".." => {
                let end = b.integer(loc)?;
                let start = a.integer(loc)?;
                let length = (end - start).abs() + 1.0;
                if length > 10_000.0 {
                    return Err(err(loc, "A range can have at most 10,000 items."));
                }
                let step = if end < start { -1.0 } else { 1.0 };
                let values = (0..length as usize)
                    .map(|i| V::Num(start + step * i as f64))
                    .collect();
                return self.list(loc, values);
            }
            _ => {}
        }
        let x = a.num(loc)?;
        let y = b.num(loc)?;
        let n = match op {
            "<" => return Ok(V::Bool(x < y)),
            ">" => return Ok(V::Bool(x > y)),
            "<=" => return Ok(V::Bool(x <= y)),
            ">=" => return Ok(V::Bool(x >= y)),
            "+" => x + y,
            "-" => x - y,
            "*" => x * y,
            "/" | "%" if y == 0.0 => return Err(err(loc, "Cannot divide by zero.")),
            "/" => x / y,
            "%" => x % y,
            _ => return Err(err(loc, format!("Unknown operator {op}."))),
        };
        Ok(V::Num(checked(loc, n)?))
    }

    fn builtin(&mut self, loc: Loc, name: &str, a: V, b: V) -> R<V> {
        match name {
            "keys" => {
                let keys = a
                    .record(loc)?
                    .ordered()
                    .into_iter()
                    .map(|(key, _)| {
                        V::Str(Rc::new(Text {
                            value: key.clone(),
                            units: utf16_len(key),
                        }))
                    })
                    .collect();
                return self.list(loc, keys);
            }
            "has" => {
                return Ok(V::Bool(
                    a.record(loc)?.fields.contains_key(&b.text(loc)?.value),
                ))
            }
            "text" => {
                return match a {
                    V::Str(s) => self.finish_string(loc, s),
                    _ => self.string(loc, a.format()),
                }
            }
            "upper" | "lower" => {
                let V::Str(mut s) = a else {
                    return Err(err(loc, "Expected text."));
                };
                let upper = name == "upper";
                if s.value.is_ascii() {
                    let value = &mut Rc::make_mut(&mut s).value;
                    if upper {
                        value.make_ascii_uppercase();
                    } else {
                        value.make_ascii_lowercase();
                    }
                    return self.finish_string(loc, s);
                }
                return self.string(
                    loc,
                    if upper {
                        s.value.to_uppercase()
                    } else {
                        s.value.to_lowercase()
                    },
                );
            }
            "len" => {
                if let V::Record(r) = &a {
                    self.spend(loc, r.fields.len())?;
                    return Ok(V::Num(r.fields.len() as f64));
                }
                if let V::Str(s) = &a {
                    self.spend(loc, s.units)?;
                    return Ok(V::Num(s.value.chars().count() as f64));
                }
            }
            "abs" | "round" | "floor" | "ceil" | "sin" | "cos" | "sqrt" => {
                let x = a.num(loc)?;
                let result = match name {
                    "abs" => x.abs(),
                    "round" => js_round(x),
                    "floor" => x.floor(),
                    "ceil" => x.ceil(),
                    "sin" => x.sin(),
                    "cos" => x.cos(),
                    _ => x.sqrt(),
                };
                return Ok(V::Num(checked(loc, result)?));
            }
            _ => {}
        }
        let items = a.items(loc)?;
        self.spend(loc, items.len())?;
        match name {
            "len" => Ok(V::Num(items.len() as f64)),
            "reverse" => self.list(loc, items.iter().rev().cloned().collect()),
            "take" | "drop" => {
                let count = b.integer(loc)?;
                if count < 0.0 {
                    return Err(err(loc, "Count must be nonnegative."));
                }
                let (head, tail) = items.split_at((count as usize).min(items.len()));
                self.list(loc, if name == "take" { head } else { tail }.to_vec())
            }
            "join" => {
                let separator = b.text(loc)?;
                self.spend(loc, a.size())?;
                let units = separator.units * items.len().saturating_sub(1);
                if units > 65_536 {
                    return Err(err(loc, "Joined text is too long."));
                }
                let mut out = String::with_capacity(units + a.size());
                for (i, item) in items.iter().enumerate() {
                    if i != 0 {
                        out.push_str(&separator.value);
                    }
                    item.write_to(&mut out, false);
                }
                self.string(loc, out)
            }
            "sum" => {
                let mut total = 0.0;
                for item in items {
                    total = checked(loc, total + item.num(loc)?)?;
                }
                Ok(V::Num(total))
            }
            "min" | "max" => {
                let (first, rest) = items
                    .split_first()
                    .ok_or_else(|| err(loc, format!("{name} needs at least one number.")))?;
                let mut result = first.num(loc)?;
                for item in rest {
                    let v = item.num(loc)?;
                    result = if name == "min" {
                        result.min(v)
                    } else {
                        result.max(v)
                    };
                }
                Ok(V::Num(result))
            }
            "sort" => {
                let mut sorted = items
                    .iter()
                    .map(|item| item.num(loc))
                    .collect::<R<Vec<_>>>()?;
                sorted.sort_by(|x, y| x.partial_cmp(y).unwrap());
                self.spend(loc, sorted.len() + 1)?;
                Ok(self.pack(sorted))
            }
            _ => Err(err(loc, format!("Unknown function {name}."))),
        }
    }
}
