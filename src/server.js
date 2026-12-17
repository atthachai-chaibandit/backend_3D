import { createApp } from './app.js';
import { config } from './config.js';
import { openDb } from './db.js';

const app = createApp(openDb());
app.listen(config.port, (err) => {
  if (err) {
    console.error(`Cannot listen on port ${config.port}: ${err.message}`);
    process.exit(1);
  }
  console.log(`API_3D listening on http://localhost:${config.port}`);
  console.log(`database: ${config.dbPath}`);
});
