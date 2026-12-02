-- When a gateway's server stopped answering (null = fine). Kept in the database so a restart of
-- the API does not forget it and offer customers a gateway that can only fail.
ALTER TABLE "PaymentGateway" ADD COLUMN "downSince" TIMESTAMP(3);
