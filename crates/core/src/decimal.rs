//! An ID the wire spells as a decimal string, since IDs pass 2⁵³ and JavaScript's numbers do not
//! hold them: `#[serde(with = "crate::decimal")]`.

use std::fmt::Display;
use std::str::FromStr;

use serde::{Deserialize, Deserializer, Serializer, de::Error};

/// Writes `id` as the decimal string that spells it.
pub fn serialize<T: Display, S: Serializer>(id: &T, s: S) -> Result<S::Ok, S::Error> {
    s.collect_str(id)
}

/// Reads a decimal string as the ID it spells; fails on anything else.
pub fn deserialize<'de, T, D>(d: D) -> Result<T, D::Error>
where
    T: FromStr<Err: Display>,
    D: Deserializer<'de>,
{
    String::deserialize(d)?.parse().map_err(Error::custom)
}
