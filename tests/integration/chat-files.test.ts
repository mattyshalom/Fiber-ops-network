import { beforeAll, describe, expect, it } from "vitest";
import { GET as download, DELETE as unsend } from "@/app/api/chat/attachments/[id]/route";
import { POST as upload } from "@/app/api/chat/channels/[id]/attachments/route";
import { GET as listMessages, POST as postMessage } from "@/app/api/chat/channels/[id]/messages/route";
import { GET as listChannels, POST as createGroup } from "@/app/api/chat/channels/route";
import { POST as openDirect } from "@/app/api/chat/direct/route";
import { DELETE as deleteMessage } from "@/app/api/chat/messages/[id]/route";
import { POST as react } from "@/app/api/chat/messages/[id]/reactions/route";
import { removeUnsent } from "@/lib/chat/attachments";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs, type TestUser } from "./helpers";

/** Team chat: photos and files as evidence, and emoji reactions. */
type Attachment = { id: string; name: string; type: string; size: number; width: number | null; height: number | null; image: boolean; url: string };
type Message = { id: string; body: string; deleted: boolean; attachments: Attachment[]; reactions: Array<{ emoji: string; userIds: string[]; names: string[] }> };

let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
// A 2 x 1 PNG (signature, IHDR) and a JPEG start are enough: the type comes from the bytes.
const PNG = Buffer.concat([Buffer.from([0x89]), Buffer.from("PNG\r\n\x1a\n", "latin1"), Buffer.from([0, 0, 0, 13]), Buffer.from("IHDR"), Buffer.from([0, 0, 0, 2, 0, 0, 0, 1]), Buffer.alloc(30)]);

function fileForm(content: Buffer | string, name: string, type = "application/octet-stream") {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(typeof content === "string" ? Buffer.from(content) : content)], name, { type }));
  return form;
}
async function put(user: TestUser, channelId: string, content: Buffer | string, name: string) {
  await signInAs(user);
  return readJson<Attachment & { error?: string }>(await upload(request(`/x`, { body: fileForm(content, name) }), params({ id: channelId })));
}
async function send(user: TestUser, channelId: string, body: string, attachmentIds: string[]) {
  await signInAs(user);
  return readJson<Message & { error?: string }>(await postMessage(request("/x", { body: { body, attachmentIds } }), params({ id: channelId })));
}

beforeAll(async () => {
  a = await createOrg("Chat files A");
  b = await createOrg("Chat files B");
  await signInAs(a.users.ENGINEER);
  const list = (await readJson<{ channels: Array<{ id: string; name: string }> }>(await listChannels())).body.channels;
  ids.general = list.find((c) => c.name === "general")!.id;
  ids.field = list.find((c) => c.name === "field")!.id;
  await signInAs(a.users.NOC_ENGINEER);
  ids.dm = (await readJson<{ id: string }>(await openDirect(request("/x", { body: { userId: a.users.ENGINEER.id } })))).body.id;
});

describe("sharing photos and files", () => {
  it("uploads a photo, sends it with or without text, and colleagues can open it", async () => {
    const photo = await put(a.users.ENGINEER, ids.field, PNG, "C:\\fakepath\\fibre cut at FAT-3.png");
    expect(photo.status).toBe(201);
    expect(photo.body).toMatchObject({ name: "fibre cut at FAT-3.png", type: "image/png", width: 2, height: 1, image: true });
    const pdf = await put(a.users.ENGINEER, ids.field, "%PDF-1.7\nreport", "OTDR report.pdf");
    expect(pdf.body.image).toBe(false);

    const sent = await send(a.users.ENGINEER, ids.field, "", [photo.body.id, pdf.body.id]);
    expect(sent.status).toBe(201);
    expect(sent.body.body).toBe("");
    expect(sent.body.attachments.map((x) => x.name)).toEqual(["fibre cut at FAT-3.png", "OTDR report.pdf"]);
    ids.photo = photo.body.id; ids.pdf = pdf.body.id; ids.message = sent.body.id;

    // A field supervisor sees it in the channel and opens both: the photo shown, the PDF downloaded.
    await signInAs(a.users.FIELD_SUPERVISOR);
    const page = await readJson<{ messages: Message[] }>(await listMessages(request("/x"), params({ id: ids.field })));
    expect(page.body.messages.at(-1)?.attachments).toHaveLength(2);
    const img = (await download(request(`/x`), params({ id: ids.photo })))!;
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/png");
    expect(img.headers.get("content-disposition")).toMatch(/^inline;/);
    expect(img.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await img.arrayBuffer()).equals(PNG)).toBe(true);
    const doc = (await download(request(`/x`), params({ id: ids.pdf })))!;
    expect(doc.headers.get("content-disposition")).toMatch(/^attachment; filename="OTDR report.pdf"/);
  });

  it("refuses files that could carry code, and files over 8 MB", async () => {
    const svg = await put(a.users.ENGINEER, ids.field, "<svg><script>alert(1)</script></svg>", "map.svg");
    expect(svg.status).toBe(415);
    expect((await put(a.users.ENGINEER, ids.field, "MZ\x90\x00\x03", "photo.jpg")).status).toBe(415);
    expect((await put(a.users.ENGINEER, ids.field, "<html><script>x</script></html>", "notes.txt")).status).toBe(415);
    expect((await put(a.users.ENGINEER, ids.field, Buffer.alloc(8 * 1024 * 1024 + 1, 0x41), "big.txt")).status).toBe(413);
  });

  it("only people who can see the conversation can open its files", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT); // not in #field
    expect((await download(request("/x"), params({ id: ids.photo })))!.status).toBe(404);
    await signInAs(b.users.ORG_ADMIN);
    expect((await download(request("/x"), params({ id: ids.photo })))!.status).toBe(404);
    // A direct message's photo: the two people only.
    const p = await put(a.users.NOC_ENGINEER, ids.dm, PNG, "ont label.png");
    await send(a.users.NOC_ENGINEER, ids.dm, "the label", [p.body.id]);
    await signInAs(a.users.ENGINEER);
    expect((await download(request("/x"), params({ id: p.body.id })))!.status).toBe(200);
    await signInAs(a.users.ORG_ADMIN);
    expect((await download(request("/x"), params({ id: p.body.id })))!.status).toBe(404);
  });

  it("an upload not yet sent is mine only, can be taken back, cannot be sent by someone else, and is cleared after a day", async () => {
    const mine = await put(a.users.ENGINEER, ids.general, PNG, "draft.png");
    await signInAs(a.users.NOC_ENGINEER);
    expect((await download(request("/x"), params({ id: mine.body.id })))!.status).toBe(404);
    const stolen = await send(a.users.NOC_ENGINEER, ids.general, "look", [mine.body.id]);
    expect(stolen.status).toBe(400);
    // Nor in another conversation than the one it was uploaded to.
    expect((await send(a.users.ENGINEER, ids.field, "x", [mine.body.id])).status).toBe(400);
    await signInAs(a.users.ENGINEER);
    expect((await unsend(request("/x", { method: "DELETE" }), params({ id: mine.body.id })))!.status).toBe(200);
    const old = await put(a.users.ENGINEER, ids.general, PNG, "forgotten.png");
    await prisma.chatAttachment.update({ where: { id: old.body.id }, data: { createdAt: new Date(Date.now() - 25 * 3_600_000) } });
    await removeUnsent();
    expect(await prisma.chatAttachment.count({ where: { id: { in: [mine.body.id, old.body.id] } } })).toBe(0);
    expect(await prisma.chatAttachment.count({ where: { id: ids.photo } })).toBe(1);
  });

  it("deleting the message deletes its files", async () => {
    await signInAs(a.users.ENGINEER);
    const temp = await put(a.users.ENGINEER, ids.general, PNG, "wrong photo.png");
    const m = await send(a.users.ENGINEER, ids.general, "oops", [temp.body.id]);
    await signInAs(a.users.ENGINEER);
    expect((await deleteMessage(request("/x", { method: "DELETE" }), params({ id: m.body.id })))!.status).toBe(200);
    expect(await prisma.chatAttachment.count({ where: { id: temp.body.id } })).toBe(0);
  });

  it("group members only post files in their group", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const g = await readJson<{ id: string }>(await createGroup(request("/x", { body: { name: "site-alagbole", memberIds: [] } })));
    expect((await put(a.users.ENGINEER, g.body.id, PNG, "x.png")).status).toBe(404);
  });
});

describe("reactions", () => {
  it("adds and takes back a reaction; several people and emoji are counted", async () => {
    const r = (user: TestUser, emoji: string) => signInAs(user).then(() => react(request("/x", { body: { emoji } }), params({ id: ids.message })));
    expect((await r(a.users.FIELD_SUPERVISOR, "👍"))!.status).toBe(200);
    await r(a.users.ORG_ADMIN, "👍");
    const last = await readJson<{ added: boolean; message: Message }>((await r(a.users.ORG_ADMIN, "✅"))!);
    expect(last.body.added).toBe(true);
    expect(last.body.message.reactions.map((x) => [x.emoji, x.userIds.length])).toEqual([["👍", 2], ["✅", 1]]);
    const back = await readJson<{ added: boolean; message: Message }>((await r(a.users.ORG_ADMIN, "👍"))!);
    expect(back.body.added).toBe(false);
    expect(back.body.message.reactions.map((x) => [x.emoji, x.names])).toEqual([["👍", [a.users.FIELD_SUPERVISOR.name]], ["✅", [a.users.ORG_ADMIN.name]]]);
  });

  it("only offered emoji, only where you can see the message", async () => {
    await signInAs(a.users.FIELD_SUPERVISOR);
    expect((await react(request("/x", { body: { emoji: "💩" } }), params({ id: ids.message })))!.status).toBe(400);
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await react(request("/x", { body: { emoji: "👍" } }), params({ id: ids.message })))!.status).toBe(404);
    await signInAs(b.users.ORG_ADMIN);
    expect((await react(request("/x", { body: { emoji: "👍" } }), params({ id: ids.message })))!.status).toBe(404);
  });
});
