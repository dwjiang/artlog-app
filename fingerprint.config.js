/** @type {import('@expo/fingerprint').Config} */
module.exports = {
  // The widget plugin copies its Swift source into the native project, which Expo cannot see from the plugin file.
  extraSources: [{ type: "dir", filePath: "plugins/widgets", reasons: ["widgetPluginSources"] }],
  sourceSkips: ["PackageJsonScriptsAll"],
};
