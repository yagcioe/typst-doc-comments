/**
 * Matrix, see `$ a_(i j) $`. Plain text costs $5. Keys are Map<K, V>.
 *
 * ```typst_render
 * #let n = 24
 * $ #math.mat(..range(n).map(i => range(n).map(j => $a_(#i #j) + sqrt(#str(i * j))$))) $
 * ```
 *
 * Text after the matrix.
 * @returns {void} nothing
 */
function matrix() {}

/**
 * ```typst_render
 * $ x
 *   + undefinedName $
 * ```
 */
function broken() {}

const price = 3;
const text = `$ ${price} $`;
matrix(broken, text);
