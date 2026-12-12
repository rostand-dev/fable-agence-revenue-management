import { describe, expect, it } from "vitest";
import { ROLES } from "@/lib/rbac";
import { invitationDaysFromEnv, mfaRequiredRoles, normalizeInviteEmail, roleRequiresMfa } from "./policy";

describe("MFA_REQUIRED_ROLES", () => {
  it("défaut « none » : aucun rôle ; vide, absent ou inconnu : aucun", () => {
    for (const raw of [undefined, "", "  ", "none", "NONE", "inconnu", "admin"]) expect(mfaRequiredRoles(raw), String(raw)).toEqual([]);
    expect(roleRequiresMfa("OWNER", "none")).toBe(false);
  });
  it("liste de rôles séparés par des virgules : casse, espaces, doublons et inconnus tolérés", () => {
    expect(mfaRequiredRoles("OWNER,TENANT_ADMIN,REVENUE_MANAGER")).toEqual(["OWNER", "TENANT_ADMIN", "REVENUE_MANAGER"]);
    expect(mfaRequiredRoles(" owner , analyst ,OWNER, bidon ")).toEqual(["OWNER", "ANALYST"]);
    expect(roleRequiresMfa("REVENUE_MANAGER", "OWNER,REVENUE_MANAGER")).toBe(true);
    expect(roleRequiresMfa("AUDITOR", "OWNER,REVENUE_MANAGER")).toBe(false);
  });
  it("« all » vise tous les rôles", () => { expect(mfaRequiredRoles("all")).toEqual([...ROLES]); });
});

describe("INVITATION_VALID_DAYS", () => {
  it("7 jours par défaut, de 1 à 30, valeur invalide : 7", () => {
    expect(invitationDaysFromEnv(undefined)).toBe(7);
    expect(invitationDaysFromEnv("")).toBe(7);
    expect(invitationDaysFromEnv("3")).toBe(3);
    expect(invitationDaysFromEnv("30")).toBe(30);
    for (const bad of ["0", "31", "-2", "2.5", "abc", "7 jours"]) expect(invitationDaysFromEnv(bad), bad).toBe(7);
  });
});

describe("adresse invitée", () => {
  it("normalisée en minuscules, refusée si ce n'est pas une adresse", () => {
    expect(normalizeInviteEmail("  Léa.Martin@Exemple.FR ")).toBe("léa.martin@exemple.fr");
    for (const bad of ["", "a@b", "a b@c.fr", "a@b.c", "x,y@z.fr", "<a@b.fr>", "a@@b.fr", "a".repeat(250) + "@b.fr"]) expect(normalizeInviteEmail(bad), bad).toBeNull();
  });
});
