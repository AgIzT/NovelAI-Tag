// Pages 的 Wrangler 3 不能解析 JSON import 属性，Node 直接导入 JSON 又必须带属性。
// 两端都支持静态 require，共用主站构建清单中的唯一版本号。
module.exports = require('../site/assets/dist.json').version;
