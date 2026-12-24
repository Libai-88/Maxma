import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { sqliteAll, sqliteGet } from "../src/store/sqlite-statements";

test("scoped reads release statements after successful and failed execution", () => {
  const db = new Database(":memory:");
  try {
    for (let i = 0; i < 32; i++) {
      expect(sqliteGet(db, `SELECT ? AS value /* get ${i} */`, i)).toEqual({ value: i });
      expect(sqliteAll(db, `SELECT ? AS value /* all ${i} */`, i)).toEqual([{ value: i }]);
    }
    expect(sqliteGet(db, "SELECT 1 WHERE 0")).toBeNull();
    expect(() => sqliteGet(db, "SELECT json(?) AS value", "invalid")).toThrow("malformed JSON");
    expect(() => sqliteAll(db, "SELECT json(?) AS value", "invalid")).toThrow("malformed JSON");
  } finally {
    db.close(true);
  }
});
