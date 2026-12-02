// vibelang-lang-cli: the Node side of the language kit (design 10.2).
export { check, checkVirtual, compilerInfo, installedLanguages, LanguageLoadError, loadLanguage, lowerFile, loweredPath, materialize, sourceFiles, writeProjectConfig } from "./project.mjs"
export { driverPath, driverSource, run, runCommand } from "./run.mjs"
export { build, generatedNotice } from "./build.mjs"
export { checkRegistry } from "./registry.mjs"
export { EXTENSION_MODULES, loadExtensions } from "./extensions.mjs"
export { COMMAND_HOME, COMMAND_TABLE, kitContext, languageCommands, main, nodeIo, parseArgs } from "./cli.mjs"
