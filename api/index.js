'use strict';
// Ponto de entrada na Vercel: todas as rotas /api/* chegam aqui (ver vercel.json).
const { handler } = require('../server');
module.exports = handler;
