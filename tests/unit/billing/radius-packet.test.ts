import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { actionsFor } from "@/lib/billing/enforce";
import { ATTR, CODE, decodeResponse, encodeRequest, encodeResponse, mikrotikRateLimit, text, verifyRequest } from "@/lib/billing/radius-packet";

describe("RADIUS dynamic authorization packets (RFC 5176)", () => {
  const secret = "s3cr3t-shared";
  const { packet, authenticator } = encodeRequest(CODE.DISCONNECT_REQUEST, 7, [text(ATTR.USER_NAME, "tn-0042"), text(ATTR.ACCT_SESSION_ID, "81a00003")], secret);

  it("builds the header and the request authenticator", () => {
    expect([packet[0], packet[1], packet.readUInt16BE(2)]).toEqual([40, 7, packet.length]);
    const expected = createHash("md5").update(Buffer.concat([packet.subarray(0, 4), Buffer.alloc(16), packet.subarray(20), Buffer.from(secret)])).digest();
    expect(authenticator.equals(expected)).toBe(true);
    expect(verifyRequest(packet, secret)).toBe(true);
    expect(verifyRequest(packet, "other")).toBe(false);
    expect(packet.subarray(20, 29).toString("hex")).toBe(`0109${Buffer.from("tn-0042").toString("hex")}`);
  });

  it("encodes the MikroTik rate limit as a vendor attribute (14988 / 8)", () => {
    const a = mikrotikRateLimit("15000k/15000k");
    expect(a.type).toBe(26);
    expect(a.value.readUInt32BE(0)).toBe(14988);
    expect([a.value[4], a.value[5]]).toEqual([8, 2 + 13]);
    expect(a.value.subarray(6).toString()).toBe("15000k/15000k");
  });

  it("accepts a genuine answer, reads the error cause, and rejects a forged one", () => {
    const cause = Buffer.alloc(4); cause.writeUInt32BE(503);
    const nak = encodeResponse(CODE.DISCONNECT_NAK, 7, authenticator, [{ type: ATTR.ERROR_CAUSE, value: cause }], secret);
    expect(decodeResponse(nak, authenticator, secret)).toMatchObject({ code: 42, identifier: 7, authentic: true, errorCause: 503 });
    expect(decodeResponse(nak, authenticator, "wrong").authentic).toBe(false);
    const tampered = Buffer.from(nak); tampered[tampered.length - 1] ^= 1;
    expect(decodeResponse(tampered, authenticator, secret).authentic).toBe(false);
    expect(() => decodeResponse(Buffer.alloc(10), authenticator, secret)).toThrow(/too short/);
  });
});

describe("what the routers are told", () => {
  const s = (status: string, over: Partial<{ accessType: "PPPOE" | "STATIC"; planId: string; staticIp: string | null }> = {}) => ({ accessType: "PPPOE" as const, status: status as never, planId: "p1", staticIp: null, ...over });
  it("PPPoE: a change of answer drops the session; a plan change on a live session changes speed", () => {
    expect(actionsFor(s("ACTIVE"), s("SUSPENDED"))).toEqual(["DISCONNECT"]);
    expect(actionsFor(s("SUSPENDED"), s("ACTIVE"))).toEqual(["DISCONNECT"]);
    expect(actionsFor(s("ACTIVE"), s("TERMINATED"))).toEqual(["DISCONNECT"]);
    expect(actionsFor(s("ACTIVE"), s("GRACE"))).toEqual([]); // same answer
    expect(actionsFor(s("ACTIVE"), s("ACTIVE", { planId: "p2" }))).toEqual(["COA"]);
    expect(actionsFor(s("SUSPENDED"), s("SUSPENDED", { planId: "p2" }))).toEqual([]); // walled garden speed is fixed
    expect(actionsFor(s("ACTIVE"), s("ACTIVE", { staticIp: "100.64.0.9" }))).toEqual(["DISCONNECT"]);
    expect(actionsFor(null, s("ACTIVE"))).toEqual([]);
  });
  it("static IP: in or out of the address list", () => {
    const st = (status: string, ip = "41.58.1.2") => s(status, { accessType: "STATIC", staticIp: ip });
    expect(actionsFor(null, st("PENDING"))).toEqual(["STATIC_SUSPEND"]);
    expect(actionsFor(null, st("ACTIVE"))).toEqual([]);
    expect(actionsFor(st("ACTIVE"), st("SUSPENDED"))).toEqual(["STATIC_SUSPEND"]);
    expect(actionsFor(st("SUSPENDED"), st("GRACE"))).toEqual(["STATIC_RESTORE"]);
    expect(actionsFor(st("SUSPENDED"), st("TERMINATED"))).toEqual([]);
    expect(actionsFor(st("SUSPENDED"), st("SUSPENDED", "41.58.1.3"))).toEqual(["STATIC_SUSPEND"]);
  });
});
