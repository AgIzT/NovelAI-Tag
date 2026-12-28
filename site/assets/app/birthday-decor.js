/* 所长生日的生日帽和彩旗：纯标记 + CSS（styles.css「所长生日」段）。横幅和选择器第一次画就要用，留在首屏脚本里。 */

export const BIRTHDAY_COLORS = ['var(--bday)', 'var(--accent)', '#ff8fb1', '#57c3ef', '#7fcf78', '#b597ff'];

/** 生日帽：条纹圆锥 + 顶上一颗绒球，CSS 负责摆到头像头顶 */
export const PARTY_HAT_HTML =
  '<span class="bd-hat" aria-hidden="true"><i class="bd-hat-cone"></i><i class="bd-hat-pom"></i></span>';

/** 彩旗：一根下垂的细绳挂七面小三角旗，每面旗绕绳上的挂点轻轻摆 */
export function buntingSVG() {
  const flags = [];
  const n = 7;
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const x = 2 + t * 216;                       // 绳子是 M2 2 Q110 30 218 2：x 随 t 线性，y = 2 + 56t(1−t)
    const y = 2 + 56 * t * (1 - t);
    const color = BIRTHDAY_COLORS[i % BIRTHDAY_COLORS.length];
    flags.push(`<path class="bb-flag" style="--i:${i};fill:${color}" d="M${(x - 9).toFixed(1)} ${y.toFixed(1)}L${(x + 9).toFixed(1)} ${y.toFixed(1)}L${x.toFixed(1)} ${(y + 15).toFixed(1)}Z"/>`);
  }
  return '<svg class="banner-bunting" viewBox="0 0 220 34" aria-hidden="true">' +
    '<path class="bb-string" d="M2 2Q110 30 218 2"/>' + flags.join('') + '</svg>';
}
