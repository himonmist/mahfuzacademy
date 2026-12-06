'use strict';
require('./src/env');
const app = require('./src/app');

const PORT = Number(process.env.PORT || 3000);
app.listen(PORT, () => {
  console.log(`MahfuzAcademy running on http://localhost:${PORT}`);
});
