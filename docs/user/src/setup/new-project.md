# Create a TypeScript project

From a checkout of the modular compiler, pack the two development packages into the same directory:

```sh
mkdir -p ../vibelang-packages
npm pack ./packages/compiler --pack-destination ../vibelang-packages
npm pack ./packages/create-vibelang --pack-destination ../vibelang-packages
cd ../vibelang-packages
npm exec --yes --package=./create-vibelang-0.1.0-dev.0.tgz -- create-vibelang my-app --no-install
cd my-app
npm install --save-dev ../vibelang-0.1.0-dev.0.tgz
npm run check
npm run build
npm start
```

The project contains a TypeScript entry point in `src/index.ts` and compiler options in `tsconfig.json`. Its only direct development dependency is the VibeLang compiler. The starter refuses to write into a nonempty directory.

The public 0.0.x starter still creates the older project layout. For optional syntax in the development version, see [Language plugins](language-plugins.md).
