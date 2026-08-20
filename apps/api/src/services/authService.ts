import crypto from "node:crypto";
import type { Request } from "express";
import type { Role, UserAccount } from "../types/domain.js";
import { UserRepository } from "../db/repository.js";
import { ensureCsrfToken } from "./securityPerimeter.js";

const loginError = "Invalid name or PIN.";
export const newPinPattern = /^\d{4}$/;
export const currentPinPattern = /^(\d{4}|\d{6})$/;

export function publicUser(user: UserAccount) {
  return {
    id: user.id,
    displayName: user.displayName,
    disambiguationLabel: user.disambiguationLabel,
    email: user.email,
    role: user.role,
    accountType: user.accountType,
    owner: user.owner,
    active: user.active,
    mustChangePin: user.mustChangePin,
    teams: user.teams,
    lastLoginAt: user.lastLoginAt,
    createdAt: user.createdAt
  };
}

export function generateTemporaryPin() {
  return crypto.randomInt(0, 10_000).toString().padStart(4, "0");
}

export function validateNewPin(pin: string) {
  return newPinPattern.test(pin);
}

export function validateCurrentPin(pin: string) {
  return currentPinPattern.test(pin);
}

export async function hashPin(pin: string) {
  const salt = crypto.randomBytes(16);
  const params = { N: 32768, r: 8, p: 1, keylen: 32 };
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(pin, salt, params.keylen, { N: params.N, r: params.r, p: params.p, maxmem: 64 * 1024 * 1024 }, (error, key) => (error ? reject(error) : resolve(key)));
  });
  return `scrypt$v=1$N=${params.N},r=${params.r},p=${params.p},keylen=${params.keylen}$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

export async function verifyPin(hash: string, pin: string) {
  const [algorithm, _version, paramText, saltText, hashText] = hash.split("$");
  if (algorithm !== "scrypt" || !paramText || !saltText || !hashText) return false;
  const params = Object.fromEntries(paramText.split(",").map((part) => {
    const [key, value] = part.split("=");
    return [key, Number(value)];
  })) as { N: number; r: number; p: number; keylen: number };
  const salt = Buffer.from(saltText, "base64url");
  const expected = Buffer.from(hashText, "base64url");
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(pin, salt, params.keylen, { N: params.N, r: params.r, p: params.p, maxmem: 64 * 1024 * 1024 }, (error, key) => (error ? reject(error) : resolve(key)));
  });
  return expected.length === derived.length && crypto.timingSafeEqual(expected, derived);
}

function regenerateSession(req: Request) {
  return new Promise<void>((resolve, reject) => {
    req.session.regenerate((error) => (error ? reject(error) : resolve()));
  });
}

export function destroySession(req: Request) {
  return new Promise<void>((resolve, reject) => {
    req.session.destroy((error) => (error ? reject(error) : resolve()));
  });
}

export async function establishSession(req: Request, user: UserAccount) {
  await regenerateSession(req);
  req.session.userId = user.id;
  req.session.role = user.role;
  req.session.authMethod = user.accountType;
  req.session.mustChangePin = user.mustChangePin;
  req.session.createdAt = Date.now();
  ensureCsrfToken(req);
}

export async function loginPinUser(req: Request, input: { userId: string; pin: string; role: "technician" | "qc" }) {
  const users = new UserRepository();
  const user = users.getUser(input.userId);
  if (!user || user.role !== input.role || user.accountType !== "technician_pin" || !user.active) {
    throw Object.assign(new Error(loginError), { status: 401 });
  }
  if (user.lockedUntil && new Date(user.lockedUntil).getTime() > Date.now()) {
    throw Object.assign(new Error(loginError), { status: 401 });
  }
  const pinHash = users.getPinHash(user.id);
  if (!pinHash || !validateCurrentPin(input.pin) || !(await verifyPin(pinHash, input.pin))) {
    users.recordLoginFailure(user.id);
    users.audit({ targetUserId: user.id, eventType: input.role === "qc" ? "qc_login_failed" : "technician_login_failed", sourceIp: req.ip });
    throw Object.assign(new Error(loginError), { status: 401 });
  }
  const loggedIn = users.recordLoginSuccess(user.id);
  const updated = input.pin.length === 6 ? users.markTechnicianPinChangeRequired(loggedIn.id)! : loggedIn;
  users.audit({ actorUserId: updated.id, targetUserId: updated.id, eventType: input.role === "qc" ? "qc_login_success" : "technician_login_success", sourceIp: req.ip });
  await establishSession(req, updated);
  return updated;
}

export async function loginTechnician(req: Request, input: { userId: string; pin: string }) {
  return loginPinUser(req, { ...input, role: "technician" });
}

export async function changeTechnicianPin(req: Request, currentPin: string, newPin: string) {
  if (!req.session.userId) throw Object.assign(new Error("Sign in required."), { status: 401 });
  if (!validateCurrentPin(currentPin) || !validateNewPin(newPin) || currentPin === newPin) {
    throw Object.assign(new Error("Create a new 4-digit PIN that contains exactly four numbers and is different from the current PIN."), { status: 400 });
  }
  const users = new UserRepository();
  const user = users.getUser(req.session.userId);
  const pinHash = user ? users.getPinHash(user.id) : null;
  if (!user || user.accountType !== "technician_pin" || !pinHash || !(await verifyPin(pinHash, currentPin))) {
    throw Object.assign(new Error(loginError), { status: 401 });
  }
  const updated = users.setTechnicianPin(user.id, await hashPin(newPin), false)!;
  req.session.mustChangePin = false;
  users.audit({ actorUserId: user.id, targetUserId: user.id, eventType: "technician_pin_changed", sourceIp: req.ip });
  return updated;
}

export function assertFinalAdminSafe(target: UserAccount, next: { active?: boolean; role?: Role }) {
  if (target.owner && (next.active === false || (next.role !== undefined && next.role !== "administrator"))) {
    throw Object.assign(new Error("OWNER_ACCOUNT_PROTECTED"), { status: 409, code: "OWNER_ACCOUNT_PROTECTED" });
  }
  const disabling = next.active === false && target.active;
  const demoting = next.role !== undefined && next.role !== "administrator" && target.role === "administrator";
  if ((disabling || demoting) && new UserRepository().activeAdminCount(target.id) === 0) {
    throw Object.assign(new Error("Cannot disable or demote the final active administrator."), { status: 409 });
  }
}
