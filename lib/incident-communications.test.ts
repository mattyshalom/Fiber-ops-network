import { describe, expect, it } from "vitest";
import { customerStatusCommunicationOutcome } from "./incident-communications";

describe("incident customer communication outcomes", () => {
  it("maps every customer confirmation result to its timeline outcome", () => {
    expect(customerStatusCommunicationOutcome("WORKING")).toBe("SERVICE_CONFIRMED");
    expect(customerStatusCommunicationOutcome("STILL_DOWN")).toBe("SERVICE_STILL_DOWN");
    expect(customerStatusCommunicationOutcome("NO_RESPONSE")).toBe("NO_ANSWER");
  });
});
