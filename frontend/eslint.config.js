const expo = require('eslint-config-expo/flat');

module.exports = [...expo, { ignores: ['.expo/**', 'dist/**', 'public/chl/plotly-*.min.js'] }];
