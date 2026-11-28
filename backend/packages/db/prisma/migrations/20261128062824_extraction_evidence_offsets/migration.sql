-- AlterTable
ALTER TABLE "extracted_values" ADD COLUMN     "evidence_end" INTEGER,
ADD COLUMN     "evidence_start" INTEGER;

-- AlterTable
ALTER TABLE "extraction_runs" ADD COLUMN     "error" TEXT;
