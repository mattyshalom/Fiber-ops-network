-- Splitter type and connector; an output can be a port (customer drop) with no outgoing core.
ALTER TABLE "OpticalSplitter" ADD COLUMN     "connector" TEXT,
ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'PLC';

ALTER TABLE "SplitterOutput" ALTER COLUMN "endpointId" DROP NOT NULL;
