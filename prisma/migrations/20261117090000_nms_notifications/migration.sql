-- P7 N3: alert rules, escalation, preferences, Telegram links, notification outbox (docs/p7-nms.md).
-- CreateTable
CREATE TABLE "NmsAlertRule" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "minSeverity" "NmsAlarmSeverity" NOT NULL DEFAULT 'MAJOR',
    "escalateAfterMinutes" INTEGER,
    "notifyRecovery" BOOLEAN NOT NULL DEFAULT true,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NmsAlertRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NmsAlertRecipient" (
    "id" UUID NOT NULL,
    "ruleId" UUID NOT NULL,
    "level" INTEGER NOT NULL DEFAULT 1,
    "userId" UUID,
    "telegramChatId" UUID,

    CONSTRAINT "NmsAlertRecipient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NmsAlertPreference" (
    "userId" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "email" BOOLEAN NOT NULL DEFAULT true,
    "telegram" BOOLEAN NOT NULL DEFAULT true,
    "whatsapp" BOOLEAN NOT NULL DEFAULT false,
    "telegramChatId" TEXT,
    "telegramUsername" TEXT,
    "quietStart" TEXT,
    "quietEnd" TEXT,
    "timeZone" TEXT NOT NULL DEFAULT 'Africa/Lagos',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NmsAlertPreference_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "NmsTelegramChat" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "chatId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "linkedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NmsTelegramChat_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NmsLinkCode" (
    "code" TEXT NOT NULL,
    "organizationId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "purpose" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NmsLinkCode_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "NmsNotification" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "alarmId" UUID NOT NULL,
    "ruleId" UUID,
    "kind" TEXT NOT NULL,
    "level" INTEGER NOT NULL,
    "occurrence" INTEGER NOT NULL,
    "channel" TEXT NOT NULL,
    "userId" UUID,
    "telegramChatId" UUID,
    "address" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NmsNotification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NmsWorkerState" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NmsWorkerState_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "NmsAlertRule_organizationId_idx" ON "NmsAlertRule"("organizationId");

-- CreateIndex
CREATE INDEX "NmsAlertRecipient_ruleId_idx" ON "NmsAlertRecipient"("ruleId");

-- CreateIndex
CREATE UNIQUE INDEX "NmsTelegramChat_organizationId_chatId_key" ON "NmsTelegramChat"("organizationId", "chatId");

-- CreateIndex
CREATE INDEX "NmsLinkCode_organizationId_idx" ON "NmsLinkCode"("organizationId");

-- CreateIndex
CREATE INDEX "NmsNotification_status_nextAttemptAt_idx" ON "NmsNotification"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "NmsNotification_alarmId_idx" ON "NmsNotification"("alarmId");

-- CreateIndex
CREATE UNIQUE INDEX "NmsNotification_alarmId_occurrence_kind_channel_address_key" ON "NmsNotification"("alarmId", "occurrence", "kind", "channel", "address");

-- AddForeignKey
ALTER TABLE "NmsAlertRule" ADD CONSTRAINT "NmsAlertRule_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsAlertRecipient" ADD CONSTRAINT "NmsAlertRecipient_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "NmsAlertRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsAlertRecipient" ADD CONSTRAINT "NmsAlertRecipient_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsAlertRecipient" ADD CONSTRAINT "NmsAlertRecipient_telegramChatId_fkey" FOREIGN KEY ("telegramChatId") REFERENCES "NmsTelegramChat"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsAlertPreference" ADD CONSTRAINT "NmsAlertPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsAlertPreference" ADD CONSTRAINT "NmsAlertPreference_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsTelegramChat" ADD CONSTRAINT "NmsTelegramChat_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsNotification" ADD CONSTRAINT "NmsNotification_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsNotification" ADD CONSTRAINT "NmsNotification_alarmId_fkey" FOREIGN KEY ("alarmId") REFERENCES "NmsAlarm"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsNotification" ADD CONSTRAINT "NmsNotification_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "NmsAlertRule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsNotification" ADD CONSTRAINT "NmsNotification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
