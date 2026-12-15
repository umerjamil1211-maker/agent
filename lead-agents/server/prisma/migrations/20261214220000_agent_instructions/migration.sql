-- Instructions the team writes for the agents' system prompts: {all, strategist, finder, analyst, writer}.
ALTER TABLE "categories" ADD COLUMN "instructions" JSONB NOT NULL DEFAULT '{}';
ALTER TABLE "brands" ADD COLUMN "instructions" JSONB NOT NULL DEFAULT '{}';
