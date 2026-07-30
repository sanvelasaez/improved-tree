const path = require('path');
const CopyPlugin = require('copy-webpack-plugin');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');

const DEV_OUTPUT  = path.resolve(__dirname, '../myfamilytree/modules_v4/improved-tree/resources');
const PROD_OUTPUT = path.resolve(__dirname, 'dist/resources');
const LOCAL_OUTPUT = path.resolve(__dirname, 'resources');

const DEV_MODULE = path.resolve(__dirname, '../myfamilytree/modules_v4/improved-tree');

module.exports = (env = {}) => {
  const isProd = process.env.NODE_ENV === 'production';
  const target = env.target || 'webtrees';
  const copyPatterns = [];

  let outputPath = DEV_OUTPUT;

  if (target === 'dist') {
    outputPath = PROD_OUTPUT;

    // Production: copy to dist/
    copyPatterns.push(
      { from: 'module.php',                to: path.resolve(__dirname, 'dist/module.php') },
      { from: 'ImprovedTreeModule.php',    to: path.resolve(__dirname, 'dist/ImprovedTreeModule.php') },
      { from: 'GraphBuilder.php',          to: path.resolve(__dirname, 'dist/GraphBuilder.php') },
      { from: 'NodePresenter.php',         to: path.resolve(__dirname, 'dist/NodePresenter.php') },
      { from: 'resources/views',           to: path.resolve(__dirname, 'dist/resources/views') },
    );
  } else if (target === 'local') {
    outputPath = LOCAL_OUTPUT;
  } else {
    // Development: sync to local webtrees installation
    copyPatterns.push(
      { from: 'module.php',                to: `${DEV_MODULE}/module.php`, force: true },
      { from: 'ImprovedTreeModule.php',    to: `${DEV_MODULE}/ImprovedTreeModule.php`, force: true },
      { from: 'GraphBuilder.php',          to: `${DEV_MODULE}/GraphBuilder.php`, force: true },
      { from: 'NodePresenter.php',         to: `${DEV_MODULE}/NodePresenter.php`, force: true },
      { from: 'resources/views',           to: `${DEV_MODULE}/resources/views`, force: true },
    );
  }

  return {
    mode: isProd ? 'production' : 'development',
    entry: {
      'improved-tree': './src/js/improved-tree.js',
    },
    devtool: isProd ? false : 'inline-source-map',
    output: {
      filename: 'js/[name].js',
      path: outputPath,
      clean: false,
    },
    plugins: [
      ...(copyPatterns.length > 0
        ? [
          new CopyPlugin({
            patterns: copyPatterns,
          }),
        ]
        : []),
      new MiniCssExtractPlugin({
        filename: 'css/[name].css',
      }),
    ],
    module: {
      rules: [
        {
          test: /\.m?js$/,
          exclude: /node_modules/,
          use: {
            loader: 'babel-loader',
            options: {
              presets: ['@babel/preset-env'],
            },
          },
        },
        {
          test: /\.(sa|sc|c)ss$/,
          use: [
            MiniCssExtractPlugin.loader,
            'css-loader',
            'postcss-loader',
            'sass-loader',
          ],
        },
      ],
    },
  };
};
