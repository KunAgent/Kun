#[derive(Clone, Debug)]
pub struct AppOwnerFields {
    pub owner_session_id: String,
    pub owner_kind: String,
    pub owner_pid: u64,
    pub owner_started_at: String,
    pub owner_process_identity: String,
    pub generation: u64,
}

pub fn escape_string(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 2);
    out.push('"');
    for ch in input.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                use std::fmt::Write;
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn skip_ws(raw: &[u8], mut i: usize) -> usize {
    while i < raw.len() && matches!(raw[i], b' ' | b'\t' | b'\r' | b'\n') {
        i += 1;
    }
    i
}

fn parse_hex4(raw: &[u8], start: usize) -> Option<u16> {
    if start + 4 > raw.len() {
        return None;
    }
    let slice = std::str::from_utf8(&raw[start..start + 4]).ok()?;
    u16::from_str_radix(slice, 16).ok()
}

fn parse_string_at(raw: &[u8], start: usize) -> Option<(String, usize)> {
    if raw.get(start) != Some(&b'"') {
        return None;
    }
    let mut i = start + 1;
    let mut out = String::new();
    while i < raw.len() {
        let byte = raw[i];
        if byte == b'"' {
            return Some((out, i + 1));
        }
        if byte < 0x20 {
            return None;
        }
        if byte == b'\\' {
            i += 1;
            let esc = *raw.get(i)?;
            i += 1;
            match esc {
                b'"' => out.push('"'),
                b'\\' => out.push('\\'),
                b'/' => out.push('/'),
                b'b' => out.push('\u{08}'),
                b'f' => out.push('\u{0c}'),
                b'n' => out.push('\n'),
                b'r' => out.push('\r'),
                b't' => out.push('\t'),
                b'u' => {
                    let first = parse_hex4(raw, i)?;
                    i += 4;
                    if (0xD800..=0xDBFF).contains(&first) {
                        if raw.get(i..i + 2) != Some(b"\\u") {
                            return None;
                        }
                        let second = parse_hex4(raw, i + 2)?;
                        if !(0xDC00..=0xDFFF).contains(&second) {
                            return None;
                        }
                        i += 6;
                        let code = 0x10000
                            + (((first as u32) - 0xD800) << 10)
                            + ((second as u32) - 0xDC00);
                        out.push(char::from_u32(code)?);
                    } else if (0xDC00..=0xDFFF).contains(&first) {
                        return None;
                    } else {
                        out.push(char::from_u32(first as u32)?);
                    }
                }
                _ => return None,
            }
            continue;
        }
        let rest = std::str::from_utf8(&raw[i..]).ok()?;
        let ch = rest.chars().next()?;
        out.push(ch);
        i += ch.len_utf8();
    }
    None
}

fn scan_number_at(raw: &[u8], start: usize) -> Option<usize> {
    let mut i = start;
    if raw.get(i) == Some(&b'-') {
        i += 1;
    }
    match *raw.get(i)? {
        b'0' => i += 1,
        b'1'..=b'9' => {
            i += 1;
            while i < raw.len() && raw[i].is_ascii_digit() {
                i += 1;
            }
        }
        _ => return None,
    }
    if raw.get(i) == Some(&b'.') {
        i += 1;
        if !raw.get(i).is_some_and(u8::is_ascii_digit) {
            return None;
        }
        while i < raw.len() && raw[i].is_ascii_digit() {
            i += 1;
        }
    }
    if matches!(raw.get(i), Some(b'e' | b'E')) {
        i += 1;
        if matches!(raw.get(i), Some(b'+' | b'-')) {
            i += 1;
        }
        if !raw.get(i).is_some_and(u8::is_ascii_digit) {
            return None;
        }
        while i < raw.len() && raw[i].is_ascii_digit() {
            i += 1;
        }
    }
    Some(i)
}

fn scan_value_at(raw: &[u8], start: usize, depth: usize) -> Option<usize> {
    if depth > 64 {
        return None;
    }
    let i = skip_ws(raw, start);
    let byte = *raw.get(i)?;
    match byte {
        b'"' => parse_string_at(raw, i).map(|(_, end)| end),
        b'{' => {
            let mut cursor = skip_ws(raw, i + 1);
            if raw.get(cursor) == Some(&b'}') {
                return Some(cursor + 1);
            }
            loop {
                let (_, key_end) = parse_string_at(raw, cursor)?;
                cursor = skip_ws(raw, key_end);
                if raw.get(cursor) != Some(&b':') {
                    return None;
                }
                cursor = scan_value_at(raw, cursor + 1, depth + 1)?;
                cursor = skip_ws(raw, cursor);
                match *raw.get(cursor)? {
                    b',' => cursor = skip_ws(raw, cursor + 1),
                    b'}' => return Some(cursor + 1),
                    _ => return None,
                }
            }
        }
        b'[' => {
            let mut cursor = skip_ws(raw, i + 1);
            if raw.get(cursor) == Some(&b']') {
                return Some(cursor + 1);
            }
            loop {
                cursor = scan_value_at(raw, cursor, depth + 1)?;
                cursor = skip_ws(raw, cursor);
                match *raw.get(cursor)? {
                    b',' => cursor = skip_ws(raw, cursor + 1),
                    b']' => return Some(cursor + 1),
                    _ => return None,
                }
            }
        }
        b't' => raw.get(i..i + 4).filter(|s| *s == b"true").map(|_| i + 4),
        b'f' => raw.get(i..i + 5).filter(|s| *s == b"false").map(|_| i + 5),
        b'n' => raw.get(i..i + 4).filter(|s| *s == b"null").map(|_| i + 4),
        b'-' | b'0'..=b'9' => scan_number_at(raw, i),
        _ => None,
    }
}

pub fn parse_string_array(raw: &str) -> Option<Vec<String>> {
    let bytes = raw.as_bytes();
    let mut cursor = skip_ws(bytes, 0);
    if bytes.get(cursor) != Some(&b'[') {
        return None;
    }
    cursor = skip_ws(bytes, cursor + 1);
    let mut items = Vec::new();
    if bytes.get(cursor) == Some(&b']') {
        return (skip_ws(bytes, cursor + 1) == bytes.len()).then_some(items);
    }
    loop {
        let (value, next) = parse_string_at(bytes, cursor)?;
        items.push(value);
        cursor = skip_ws(bytes, next);
        match *bytes.get(cursor)? {
            b',' => cursor = skip_ws(bytes, cursor + 1),
            b']' => return (skip_ws(bytes, cursor + 1) == bytes.len()).then_some(items),
            _ => return None,
        }
    }
}

pub fn find_top_level_span(raw: &[u8], target_key: &str) -> Option<(usize, usize)> {
    let mut cursor = skip_ws(raw, 0);
    if raw.get(cursor) != Some(&b'{') {
        return None;
    }
    cursor = skip_ws(raw, cursor + 1);
    if raw.get(cursor) == Some(&b'}') {
        return None;
    }
    loop {
        let (key, key_end) = parse_string_at(raw, cursor)?;
        cursor = skip_ws(raw, key_end);
        if raw.get(cursor) != Some(&b':') {
            return None;
        }
        let val_start = skip_ws(raw, cursor + 1);
        let val_end = scan_value_at(raw, val_start, 0)?;
        if key == target_key {
            return Some((val_start, val_end));
        }
        cursor = skip_ws(raw, val_end);
        match *raw.get(cursor)? {
            b',' => cursor = skip_ws(raw, cursor + 1),
            b'}' => return None,
            _ => return None,
        }
    }
}

pub fn extract_string(raw: &[u8], key: &str) -> Option<String> {
    let (start, end) = find_top_level_span(raw, key)?;
    let (value, parsed_end) = parse_string_at(raw, start)?;
    (parsed_end == end).then_some(value)
}

pub fn extract_u64(raw: &[u8], key: &str) -> Option<u64> {
    let (start, end) = find_top_level_span(raw, key)?;
    std::str::from_utf8(&raw[start..end]).ok()?.parse::<u64>().ok()
}

pub fn extract_bool(raw: &[u8], key: &str) -> Option<bool> {
    let (start, end) = find_top_level_span(raw, key)?;
    match &raw[start..end] {
        b"true" => Some(true),
        b"false" => Some(false),
        _ => None,
    }
}

pub fn is_exact_instance_id_object(raw: &[u8], expected: &str) -> Result<bool, ()> {
    let end = scan_value_at(raw, 0, 0).ok_or(())?;
    if skip_ws(raw, end) != raw.len() {
        return Err(());
    }
    let mut cursor = skip_ws(raw, 0);
    if raw.get(cursor) != Some(&b'{') {
        return Ok(false);
    }
    cursor = skip_ws(raw, cursor + 1);
    let Some((key, key_end)) = parse_string_at(raw, cursor) else {
        return Ok(false);
    };
    if key != "instanceId" {
        return Ok(false);
    }
    cursor = skip_ws(raw, key_end);
    if raw.get(cursor) != Some(&b':') {
        return Ok(false);
    }
    cursor = skip_ws(raw, cursor + 1);
    let Some((value, val_end)) = parse_string_at(raw, cursor) else {
        return Ok(false);
    };
    cursor = skip_ws(raw, val_end);
    Ok(raw.get(cursor) == Some(&b'}') && value == expected)
}

pub fn rewrite_top_level_u64(raw: &[u8], key: &str, value: u64) -> Option<Vec<u8>> {
    let (start, end) = find_top_level_span(raw, key)?;
    let rendered = value.to_string();
    let mut out = Vec::with_capacity(raw.len() + rendered.len());
    out.extend_from_slice(&raw[..start]);
    out.extend_from_slice(rendered.as_bytes());
    out.extend_from_slice(&raw[end..]);
    Some(out)
}

pub fn insert_top_level_raw_field(raw: &[u8], key: &str, raw_value: &str) -> Option<Vec<u8>> {
    let open = skip_ws(raw, 0);
    if raw.get(open) != Some(&b'{') {
        return None;
    }
    let close_after = scan_value_at(raw, open, 0)?;
    if skip_ws(raw, close_after) != raw.len() || close_after == 0 || raw[close_after - 1] != b'}' {
        return None;
    }
    let close_idx = close_after - 1;
    let empty = skip_ws(raw, open + 1) == close_idx;
    let encoded_key = escape_string(key);
    let mut out = Vec::with_capacity(raw.len() + encoded_key.len() + raw_value.len() + 3);
    out.extend_from_slice(&raw[..close_idx]);
    if !empty {
        out.push(b',');
    }
    out.extend_from_slice(encoded_key.as_bytes());
    out.push(b':');
    out.extend_from_slice(raw_value.as_bytes());
    out.push(b'}');
    Some(out)
}

pub fn parse_app_owner(raw: &[u8]) -> Option<AppOwnerFields> {
    let end = scan_value_at(raw, 0, 0)?;
    if skip_ws(raw, end) != raw.len() || raw.get(skip_ws(raw, 0)) != Some(&b'{') {
        return None;
    }
    Some(AppOwnerFields {
        owner_session_id: extract_string(raw, "ownerSessionId")?,
        owner_kind: extract_string(raw, "ownerKind")?,
        owner_pid: extract_u64(raw, "ownerPid")?,
        owner_started_at: extract_string(raw, "ownerStartedAt")?,
        owner_process_identity: extract_string(raw, "ownerProcessIdentity")?,
        generation: extract_u64(raw, "generation")?,
    })
}

pub fn message_matches_owner(raw_line: &[u8], expected: &AppOwnerFields) -> bool {
    let Some((start, end)) = find_top_level_span(raw_line, "owner") else {
        return false;
    };
    let Some(actual) = parse_app_owner(&raw_line[start..end]) else {
        return false;
    };
    actual.owner_session_id == expected.owner_session_id
        && actual.owner_kind == expected.owner_kind
        && actual.owner_pid == expected.owner_pid
        && actual.owner_started_at == expected.owner_started_at
        && actual.owner_process_identity == expected.owner_process_identity
        && actual.generation == expected.generation
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrites_only_top_level_pid() {
        let src = br#"{"nested":{"pid":999},"pid":123,"text":"\"pid\":456"}"#;
        let out = rewrite_top_level_u64(src, "pid", 77).unwrap();
        assert_eq!(
            String::from_utf8(out).unwrap(),
            r#"{"nested":{"pid":999},"pid":77,"text":"\"pid\":456"}"#
        );
    }

    #[test]
    fn validates_exact_instance_id_payload() {
        assert_eq!(is_exact_instance_id_object(br#"{"instanceId":"abc"}"#, "abc"), Ok(true));
        assert_eq!(is_exact_instance_id_object(br#"{"instanceId":"abc","x":1}"#, "abc"), Ok(false));
        assert_eq!(is_exact_instance_id_object(br#"{"instanceId":"xyz"}"#, "abc"), Ok(false));
        assert_eq!(is_exact_instance_id_object(br#"{bad"#, "abc"), Err(()));
    }

    #[test]
    fn inserts_raw_field_cleanly() {
        let out = insert_top_level_raw_field(br#"{"ok":true}"#, "gateway", r#"{"mode":"native"}"#).unwrap();
        assert_eq!(String::from_utf8(out).unwrap(), r#"{"ok":true,"gateway":{"mode":"native"}}"#);
    }
}
