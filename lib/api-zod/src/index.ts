export * from "./generated/api";
export * from "./generated/types";
export { ChangeTicketTypeBody } from "./generated/api";
// Orval uses this name for both the path validator and query type. Resolve the
// barrel explicitly while keeping the query type available under a clear name.
export { GetCustomerServicesParams } from "./generated/api";
export type { GetCustomerServicesParams as CustomerServicesQuery } from "./generated/types/getCustomerServicesParams";
export { GetCustomerContractedServicesPdfParams } from "./generated/api";
export type { GetCustomerContractedServicesPdfParams as ContractedServicesPdfQuery } from "./generated/types/getCustomerContractedServicesPdfParams";
export { CustomerContractedServicesTargetsParams } from "./generated/api";
export type { CustomerContractedServicesTargetsParams as ContractedServicesTargetsQuery } from "./generated/types/customerContractedServicesTargetsParams";
export { GetConversationParams } from "./generated/api";
export type { GetConversationParams as ConversationQuery } from "./generated/types/getConversationParams";
export {
  UpdateSeasonSnowTeamParams,
  DeleteSeasonSnowTeamParams,
} from "./generated/api";
export type { UpdateSeasonSnowTeamParams as UpdateSnowTeamSeasonQuery } from "./generated/types/updateSeasonSnowTeamParams";
export type { DeleteSeasonSnowTeamParams as DeleteSnowTeamSeasonQuery } from "./generated/types/deleteSeasonSnowTeamParams";
export { GetSnowCustomerSheetParams } from "./generated/api";
export type { GetSnowCustomerSheetParams as SnowCustomerSheetQuery } from "./generated/types/getSnowCustomerSheetParams";
