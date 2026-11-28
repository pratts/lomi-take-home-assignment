/*
  Warnings:

  - Added the required column `filename` to the `document_versions` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE "document_versions" ADD COLUMN     "filename" TEXT NOT NULL,
ADD COLUMN     "upload_expires_at" TIMESTAMP(3);
