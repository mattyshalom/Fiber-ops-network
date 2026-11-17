import { IncidentCommunicationOutcome, IncidentCustomerStatus } from "@prisma/client";

const customerStatusOutcomes: Record<
  Exclude<IncidentCustomerStatus, "PENDING">,
  IncidentCommunicationOutcome
> = {
  WORKING: IncidentCommunicationOutcome.SERVICE_CONFIRMED,
  STILL_DOWN: IncidentCommunicationOutcome.SERVICE_STILL_DOWN,
  NO_RESPONSE: IncidentCommunicationOutcome.NO_ANSWER,
};

export function customerStatusCommunicationOutcome(
  status: Exclude<IncidentCustomerStatus, "PENDING">,
): IncidentCommunicationOutcome {
  return customerStatusOutcomes[status];
}
