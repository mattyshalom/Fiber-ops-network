import { describe, expect, it } from "vitest";
import { bodyToComposer, cleanBody, composerToBody, mentionToken, parseMessage, plainText, refToken, serialize } from "@/lib/chat/tokens";

const ADE = "11111111-2222-4333-8444-555555555555";
const CORE = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

describe("chat tokens", () => {
  it("parses mentions and references between text", () => {
    const body = `Hi @[Ade Bello](user:${ADE}), #[core-1](device:${CORE}) is down.`;
    expect(parseMessage(body)).toEqual([
      { type: "text", text: "Hi " },
      { type: "mention", userId: ADE, label: "Ade Bello" },
      { type: "text", text: ", " },
      { type: "ref", kind: "device", id: CORE, label: "core-1" },
      { type: "text", text: " is down." },
    ]);
    expect(serialize(parseMessage(body))).toBe(body);
    expect(plainText(body)).toBe("Hi @Ade Bello, #core-1 is down.");
  });

  it("leaves mismatched or malformed tokens as text", () => {
    expect(parseMessage(`#[Ade](user:${ADE})`)).toEqual([{ type: "text", text: `#[Ade](user:${ADE})` }]);
    expect(parseMessage(`@[core](device:${CORE})`)).toEqual([{ type: "text", text: `@[core](device:${CORE})` }]);
    expect(parseMessage("@[x](user:not-a-uuid)")).toEqual([{ type: "text", text: "@[x](user:not-a-uuid)" }]);
    expect(parseMessage(`@[x](site:${ADE})`)).toHaveLength(1);
  });

  it("lower-cases ids and keeps HTML as plain text", () => {
    const [segment] = parseMessage(`@[A](user:${ADE.toUpperCase()})`);
    expect(segment).toEqual({ type: "mention", userId: ADE, label: "A" });
    expect(parseMessage("<img src=x onerror=alert(1)>")).toEqual([{ type: "text", text: "<img src=x onerror=alert(1)>" }]);
  });

  it("builds safe tokens from awkward labels", () => {
    expect(mentionToken(ADE, "Weird ] name [x]")).toBe(`@[Weird   name  x](user:${ADE})`);
    expect(refToken("customer", CORE, "")).toBe(`#[?](customer:${CORE})`);
    expect(parseMessage(mentionToken(ADE, "a]b"))[0].type).toBe("mention");
  });

  it("cleans input", () => {
    expect(cleanBody("  hi\r\nthere\u0000\u0007  ")).toBe("hi\nthere");
    expect(cleanBody("a\n\n\n\n\n\nb")).toBe("a\n\n\nb");
    expect(cleanBody("tab\tok")).toBe("tab\tok");
  });

  it("turns the composer's picked names into tokens, longest first", () => {
    const picked = new Map([
      ["@Ade", mentionToken("99999999-2222-4333-8444-555555555555", "Ade")],
      ["@Ade Bello", mentionToken(ADE, "Ade Bello")],
      ["#core-1", refToken("device", CORE, "core-1")],
    ]);
    const body = composerToBody("@Ade Bello and @Ade: look at #core-1 (and $& stays)", picked);
    expect(parseMessage(body).filter((s) => s.type !== "text")).toEqual([
      { type: "mention", userId: ADE, label: "Ade Bello" },
      { type: "mention", userId: "99999999-2222-4333-8444-555555555555", label: "Ade" },
      { type: "ref", kind: "device", id: CORE, label: "core-1" },
    ]);
    expect(body.endsWith("(and $& stays)")).toBe(true);
    // Typed by hand without picking: stays text.
    expect(composerToBody("@Nobody", new Map())).toBe("@Nobody");
  });

  it("round-trips a message through the composer for editing", () => {
    const body = `Ping @[Ade Bello](user:${ADE}) about #[core-1](device:${CORE})`;
    const { text, picked } = bodyToComposer(body);
    expect(text).toBe("Ping @Ade Bello about #core-1");
    expect(composerToBody(text, picked)).toBe(body);
  });
});
