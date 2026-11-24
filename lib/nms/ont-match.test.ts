import { describe, expect, it } from "vitest";
import { buildIndex, isConfident, parseMatchCsv, suggestFor, words } from "@/lib/nms/ont-match";

const index = buildIndex([
  { id: "ada", accountRef: "TN-00012", name: "Ada Obi", phone: "0803 123 4567", usernames: ["ada.obi"] },
  { id: "ada2", accountRef: "TN-00013", name: "Ada Okafor", phone: null, usernames: [] },
  { id: "bayo", accountRef: "IFB400", name: "Adebayo Oluwaseun Adeyemi", phone: "+2348051112222", usernames: ["ifb400"] },
  { id: "chi", accountRef: "TN-00020", name: "Chi", phone: null, usernames: [] },
]);

describe("suggesting customers from ONT descriptions", () => {
  it("splits descriptions into words", () => {
    expect(words("ORE_OMOLE2 Ada-Obi FAT3_P4")).toEqual(["ore", "omole2", "ada", "obi", "fat3", "p4"]);
  });

  it("a full short name, or most of a long one", () => {
    const ada = suggestFor("OMOLE ada obi FAT3 4", index);
    expect(ada.map((s) => s.customerId)).toEqual(["ada"]);
    expect(ada[0].reason).toContain("name (2 of 2 words)"); // and her PPPoE name ada.obi
    expect(suggestFor("Ada house", index)).toEqual([]); // "Ada" alone fits two customers' first name only
    expect(suggestFor("adebayo adeyemi phase2", index)[0]).toMatchObject({ customerId: "bayo", reason: "name (2 of 3 words)" });
  });

  it("phone numbers and account / PPPoE names count on their own", () => {
    expect(suggestFor("Mr X 08031234567", index)[0]).toMatchObject({ customerId: "ada", reason: "phone number" });
    expect(suggestFor("GAT tn00013 blk A", index)[0]).toMatchObject({ customerId: "ada2", reason: "account / PPPoE name" });
    expect(suggestFor("IFB400", index)[0].customerId).toBe("bayo");
  });

  it("is confident only when one customer clearly wins", () => {
    expect(isConfident(suggestFor("ada obi 08031234567", index))).toBe(true);
    expect(isConfident([])).toBe(false);
    expect(isConfident([{ customerId: "a", accountRef: "", name: "", score: 3, reason: "" }, { customerId: "b", accountRef: "", name: "", score: 3, reason: "" }])).toBe(false);
  });
});

describe("importing serial + account lists", () => {
  it("accepts flexible headers and either serial form", () => {
    const r = parseMatchCsv("ONU Serial,Account Number\nHWTC9D52A4A4,TN-00012\n485754439D52A4A4 , IFB400\n,\n");
    expect(r).toEqual({ error: null, rows: [{ line: 2, serial: "HWTC9D52A4A4", ref: "TN-00012" }, { line: 3, serial: "HWTC9D52A4A4", ref: "IFB400" }] });
    expect(parseMatchCsv("a,b\n1,2").error).toMatch(/Name the columns/);
  });
});
