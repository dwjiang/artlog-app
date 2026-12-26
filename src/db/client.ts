import { drizzle } from "drizzle-orm/expo-sqlite";
import { openDatabaseSync } from "expo-sqlite";

import { withKeptStatements } from "./kept-statements";
import * as schema from "./schema";

const sqlite = openDatabaseSync("artlog.db", { enableChangeListener: true });
// SQLite leaves foreign keys off per connection; the schema's references are meant to hold.
sqlite.execSync("PRAGMA foreign_keys = ON");

export const db = drizzle(withKeptStatements(sqlite), { schema });
