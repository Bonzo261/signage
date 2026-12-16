import pg from "pg";
import { config } from "./config.js";

// DATE-kolommen als 'YYYY-MM-DD'-tekst teruggeven in plaats van als JS Date (voorkomt tijdzonefouten).
pg.types.setTypeParser(1082, (v) => v);

export type Db = pg.Pool;

export function createPool(connectionString = config.databaseUrl): Db {
  return new pg.Pool({ connectionString, max: 10 });
}
