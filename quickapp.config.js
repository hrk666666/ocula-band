// aiot-toolkit 编译参数配置
//
// enableJsc：把页面与应用的 js 编译为 jsc（QuickJS）字节码，省去设备端解析/编译
// 开销，启动更快、包体更小。注意键名必须写成驼峰 enableJsc —— aiot-toolkit 用
// commander 把 `--enable-jsc` 解析成 options.enableJsc，quickapp.config.js 的 cli
// 块是直接 merge 进 options 的，写连字符键（"enable-jsc"）不会生效。
//
// 依赖 @aiot-toolkit/jsc（官方 aiotjsc 二进制），装在 tools/node_modules。
module.exports = {
  cli: {
    enableJsc: true
  }
}
