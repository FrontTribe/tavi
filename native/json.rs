// Standalone JSON input is opt-in. Parse one complete document, then charge
// the execution budget for the final value, as the JavaScript host does.
use std::io::Read;

const JSON_LIMIT: usize = 1_048_576;
const INPUT_LOC: Loc = (1, 1);

enum InputValue {
    Null,
    Bool(bool),
    Number(f64),
    Text(String),
    List(Vec<InputValue>),
    Record(BTreeMap<String, InputValue>),
}

impl InputValue {
    fn into_tavi(self, rt: &mut Runtime) -> R<V> {
        rt.spend(INPUT_LOC, 1)?;
        match self {
            Self::Null => Ok(V::Null),
            Self::Bool(b) => Ok(V::Bool(b)),
            Self::Number(n) => Ok(V::Num(checked(INPUT_LOC, n)?)),
            Self::Text(s) => rt.string(INPUT_LOC, s),
            Self::List(xs) => {
                let items = xs.into_iter().map(|x| x.into_tavi(rt)).collect::<R<_>>()?;
                rt.list(INPUT_LOC, items)
            }
            Self::Record(fields) => {
                let fields = fields
                    .into_iter()
                    .map(|(key, value)| Ok((key, value.into_tavi(rt)?)))
                    .collect::<R<_>>()?;
                rt.dictionary(INPUT_LOC, fields)
            }
        }
    }
}

struct JsonReader<'a> {
    chars: std::iter::Peekable<std::str::Chars<'a>>,
}

fn invalid_json() -> Error {
    err(INPUT_LOC, "Invalid JSON input.")
}

impl JsonReader<'_> {
    fn whitespace(&mut self) {
        while let Some(' ' | '\n' | '\r' | '\t') = self.chars.peek() {
            self.chars.next();
        }
    }

    fn expect(&mut self, token: &str) -> R<()> {
        for c in token.chars() {
            if self.chars.next() != Some(c) {
                return Err(invalid_json());
            }
        }
        Ok(())
    }

    fn hex(&mut self) -> R<u32> {
        let mut code = 0;
        for _ in 0..4 {
            code = 16 * code
                + self
                    .chars
                    .next()
                    .and_then(|c| c.to_digit(16))
                    .ok_or_else(invalid_json)?;
        }
        Ok(code)
    }

    fn unicode(&mut self) -> R<char> {
        let first = self.hex()?;
        let code = if (0xd800..=0xdbff).contains(&first) {
            self.expect("\\u")?;
            let second = self.hex()?;
            if !(0xdc00..=0xdfff).contains(&second) {
                return Err(invalid_json());
            }
            0x10000 + (first - 0xd800) * 1024 + (second - 0xdc00)
        } else {
            first
        };
        char::from_u32(code).ok_or_else(invalid_json)
    }

    fn string(&mut self) -> R<String> {
        self.expect("\"")?;
        let mut text = String::new();
        loop {
            let c = self.chars.next().ok_or_else(invalid_json)?;
            match c {
                '"' => return Ok(text),
                '\\' => text.push(match self.chars.next().ok_or_else(invalid_json)? {
                    c @ ('"' | '\\' | '/') => c,
                    'b' => '\u{08}',
                    'f' => '\u{0c}',
                    'n' => '\n',
                    'r' => '\r',
                    't' => '\t',
                    'u' => self.unicode()?,
                    _ => return Err(invalid_json()),
                }),
                '\0'..='\u{1f}' => return Err(invalid_json()),
                _ => text.push(c),
            }
        }
    }

    fn digits(&mut self, token: &mut String) -> R<()> {
        let start = token.len();
        while let Some(c) = self.chars.next_if(char::is_ascii_digit) {
            token.push(c);
        }
        if token.len() == start {
            return Err(invalid_json());
        }
        Ok(())
    }

    fn number(&mut self) -> R<InputValue> {
        let mut token = String::new();
        if self.chars.next_if_eq(&'-').is_some() {
            token.push('-');
        }
        if self.chars.next_if_eq(&'0').is_some() {
            token.push('0');
        } else {
            self.digits(&mut token)?;
        }
        if self.chars.next_if_eq(&'.').is_some() {
            token.push('.');
            self.digits(&mut token)?;
        }
        if self.chars.next_if(|&c| c == 'e' || c == 'E').is_some() {
            token.push('e');
            if let Some(sign) = self.chars.next_if(|&c| c == '-' || c == '+') {
                token.push(sign);
            }
            self.digits(&mut token)?;
        }
        token
            .parse()
            .map(InputValue::Number)
            .map_err(|_| invalid_json())
    }

    fn value(&mut self, depth: usize) -> R<InputValue> {
        self.whitespace();
        match self.chars.peek() {
            Some('n') => {
                self.expect("null")?;
                Ok(InputValue::Null)
            }
            Some('t') => {
                self.expect("true")?;
                Ok(InputValue::Bool(true))
            }
            Some('f') => {
                self.expect("false")?;
                Ok(InputValue::Bool(false))
            }
            Some('"') => self.string().map(InputValue::Text),
            Some('-' | '0'..='9') => self.number(),
            Some('[' | '{') if depth >= 64 => {
                Err(err(INPUT_LOC, "Input data is nested too deeply."))
            }
            Some('[') => {
                self.chars.next();
                self.whitespace();
                let mut values = Vec::new();
                if self.chars.next_if_eq(&']').is_none() {
                    loop {
                        if values.len() >= 10_000 {
                            return Err(err(INPUT_LOC, "A list can have at most 10,000 items."));
                        }
                        values.push(self.value(depth + 1)?);
                        self.whitespace();
                        if self.chars.next_if_eq(&']').is_some() {
                            break;
                        }
                        self.expect(",")?;
                    }
                }
                Ok(InputValue::List(values))
            }
            Some('{') => {
                self.chars.next();
                self.whitespace();
                let mut fields = BTreeMap::new();
                if self.chars.next_if_eq(&'}').is_none() {
                    loop {
                        self.whitespace();
                        let key = self.string()?;
                        self.whitespace();
                        self.expect(":")?;
                        // As in JSON.parse, the last occurrence of a key wins.
                        fields.insert(key, self.value(depth + 1)?);
                        if fields.len() > 10_000 {
                            return Err(err(INPUT_LOC, "A record can have at most 10,000 fields."));
                        }
                        self.whitespace();
                        if self.chars.next_if_eq(&'}').is_some() {
                            break;
                        }
                        self.expect(",")?;
                    }
                }
                Ok(InputValue::Record(fields))
            }
            _ => Err(invalid_json()),
        }
    }
}

fn read_json_input() -> R<InputValue> {
    let mut buffer = Vec::new();
    std::io::stdin()
        .lock()
        .take((JSON_LIMIT + 1) as u64)
        .read_to_end(&mut buffer)
        .map_err(|_| err(INPUT_LOC, "Could not read JSON input."))?;
    if buffer.len() > JSON_LIMIT {
        return Err(err(INPUT_LOC, "JSON input exceeds 1,048,576 bytes."));
    }
    let text = std::str::from_utf8(&buffer).map_err(|_| invalid_json())?;
    let mut reader = JsonReader {
        chars: text.chars().peekable(),
    };
    let value = reader.value(0)?;
    reader.whitespace();
    if reader.chars.next().is_some() {
        return Err(invalid_json());
    }
    Ok(value)
}
