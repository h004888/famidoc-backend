-- Cho phép mỗi giấy tờ chuyên môn của bác sĩ có tối đa 5 tệp scan
ALTER TABLE "doctor_credentials" ADD COLUMN "files" JSONB;
