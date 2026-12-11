-- CreateEnum
CREATE TYPE "InitializationStatus" AS ENUM ('IN_PROGRESS', 'READY', 'RUNNING', 'FAILED', 'COMPLETED');

-- CreateTable
CREATE TABLE "initialization_runs" (
    "id" UUID NOT NULL,
    "status" "InitializationStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "active_step" TEXT NOT NULL DEFAULT 'academic',
    "datasets" JSONB,
    "validation" JSONB,
    "import_result" JSONB,
    "progress" JSONB,
    "skipped" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "started_by_id" UUID,
    "last_error" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "validated_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3),

    CONSTRAINT "initialization_runs_pkey" PRIMARY KEY ("id")
);
