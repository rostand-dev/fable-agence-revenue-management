import { describe, expect, it } from "vitest";
import { chargeDatabaseUrl, chargeEnv } from "./config";

const url = (u?: string) => () => chargeDatabaseUrl({ CHARGE_DATABASE_URL: u });

describe("chargeDatabaseUrl : garde-fous (le seed fait drop schema public cascade)", () => {
  it("accepte localhost, 127.0.0.1 et [::1] avec une base « charge »", () => {
    expect(chargeDatabaseUrl({})).toBe("postgresql://postgres:postgres@localhost:5432/nuitsignal_charge");
    for (const h of ["localhost", "127.0.0.1", "[::1]"]) expect(url(`postgresql://u:p@${h}:5432/nuitsignal_charge_x`)()).toContain(h);
  });
  it("refuse un hôte distant", () => {
    expect(url("postgresql://u:p@db.example.com:5432/nuitsignal_charge")).toThrow(/locale/);
    expect(url("postgresql://u:p@10.0.0.5/nuitsignal_charge")).toThrow(/locale/);
    expect(url("postgresql://u:p@localhost.evil.com/nuitsignal_charge")).toThrow(/locale/);
    expect(url("postgresql://u:p@localhost,db.example.com/nuitsignal_charge")).toThrow(/locale/);
  });
  it("refuse ?host= et ?hostaddr= (pg-connection-string écraserait l'hôte), et tout autre paramètre ou fragment", () => {
    expect(url("postgresql://u:p@localhost/nuitsignal_charge?host=db.example.com")).toThrow(/paramètre/);
    expect(url("postgresql://u:p@localhost/nuitsignal_charge?hostaddr=10.1.2.3")).toThrow(/paramètre/);
    expect(url("postgresql://u:p@localhost/nuitsignal_charge?dbname=production")).toThrow(/paramètre/);
    expect(url("postgresql://u:p@localhost/nuitsignal_charge?sslmode=disable")).toThrow(/paramètre/);
    expect(url("postgresql://u:p@localhost/nuitsignal_charge?")).toThrow(/paramètre/);
    expect(url("postgresql://u:p@localhost/nuitsignal_charge#x")).toThrow(/paramètre/);
    expect(url("postgresql:///nuitsignal_charge?host=/var/run/postgresql")).toThrow();
  });
  it("refuse une base sans « charge », un protocole étranger et une chaîne illisible", () => {
    expect(url("postgresql://u:p@localhost:5432/nuitsignal")).toThrow(/charge/);
    expect(url("postgresql://u:p@localhost:5432/nuitsignal_test_x")).toThrow(/charge/);
    expect(url("postgresql://u:p@localhost:5432/")).toThrow(/charge/);
    expect(url("http://localhost/nuitsignal_charge")).toThrow();
    expect(url("pas une url")).toThrow(/illisible/);
  });
});

describe("chargeEnv : rien ne sort de la machine", () => {
  it("e-mail désactivé, SuperHote et webhooks locaux ou vides, faux serveurs locaux", () => {
    const e = chargeEnv();
    expect(e.RESEND_API_KEY).toBe(""); expect(e.EMAIL_FROM).toBe("");
    expect(e.SUPERHOTE_WEBHOOK_BASE_URL).toBe("");
    expect(e.SUPERHOTE_API_BASE).toMatch(/^http:\/\/127\.0\.0\.1:/);
    for (const k of ["PRICELABS_API_BASE", "ANTHROPIC_API_BASE", "OPENAI_API_BASE", "MISTRAL_API_BASE", "AGNES_API_BASE", "ONEMINAI_API_BASE", "APP_URL"]) expect(e[k], k).toMatch(/^http:\/\/127\.0\.0\.1:/);
  });
});
