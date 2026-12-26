//! Crate docs.
//!
//! ```typst_render
//! $ integral_0^1 x dif x $
//! ```

/// Squares a number, `$ f(x) = x^2 $`.
///
/// ```typst_render
/// $ f(x) = x^2
///
///   + 0 $
/// ```
///
/// ```typst_render
/// = Heading
/// ```
/// Text after the heading.
#[inline]
pub fn square(x: f64) -> f64 {
    x * x
}

pub fn fourth(x: f64) -> f64 {
    square(square(x))
}
