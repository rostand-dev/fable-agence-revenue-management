import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const migrate = vi.fn();
vi.mock("drizzle-orm/node-postgres/migrator", () => ({ migrate: (...a: unknown[]) => migrate(...a) }));
vi.mock("drizzle-orm/node-postgres", () => ({ drizzle: () => ({}) }));
vi.mock("pg", () => ({ Pool: class { } }));

describe("ensureMigrated", () => {
  beforeEach(() => {
    vi.resetModules();
    migrate.mockReset();
    (globalThis as { __nsMigrated?: unknown; __nsPool?: unknown }).__nsMigrated = undefined;
    (globalThis as { __nsPool?: unknown }).__nsPool = undefined;
    process.env.DATABASE_URL = "postgres://x";
  });
  afterEach(() => { delete process.env.DATABASE_URL; });

  it("retente après un échec au lieu de garder l'erreur en mémoire", async () => {
    migrate.mockRejectedValueOnce(new Error("base absente")).mockResolvedValueOnce(undefined);
    const { ensureMigrated } = await import("./index");
    await expect(ensureMigrated()).rejects.toThrow("base absente");
    await new Promise((r) => setImmediate(r));
    await expect(ensureMigrated()).resolves.toBeUndefined();
    expect(migrate).toHaveBeenCalledTimes(2);
  });
  it("ne migre qu'une fois quand ça réussit", async () => {
    migrate.mockResolvedValue(undefined);
    const { ensureMigrated } = await import("./index");
    await ensureMigrated(); await ensureMigrated();
    expect(migrate).toHaveBeenCalledTimes(1);
  });
});
