import type { components } from "./schema";

type S = components["schemas"];

export type AuthUser = S["AuthUser"];
export type Role = AuthUser["role"];
export type DocumentSummary = S["DocumentSummary"];
export type DocumentDetail = S["DocumentDetail"];
export type DocumentList = S["DocumentList"];
export type VersionSummary = S["VersionSummary"];
export type VersionDetail = S["VersionDetail"];
export type Value = S["Value"];
export type Review = S["Review"];
export type PreviousValue = S["PreviousValue"];
export type Progress = S["Progress"];
export type ReviewRequest = S["ReviewRequest"];
export type ReviewResponse = S["ReviewResponse"];
export type UploadTargetResponse = S["UploadTargetResponse"];
export type VersionStatus = VersionSummary["status"];
export type ValueState = Value["state"];
export type DocumentType = DocumentSummary["type"];
