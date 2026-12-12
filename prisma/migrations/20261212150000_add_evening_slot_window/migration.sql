-- Mở rộng sổ cái ca khám cho khung Tối (Tư vấn Video 19:00–22:00).
-- Chỉ nới lỏng ràng buộc giá trị; không đổi kiểu cột hay dữ liệu hiện có.
ALTER TABLE "doctor_slot_bookings"
  DROP CONSTRAINT IF EXISTS "doctor_slot_bookings_window_check";

ALTER TABLE "doctor_slot_bookings"
  ADD CONSTRAINT "doctor_slot_bookings_window_check"
  CHECK ("slot_window" IN ('MORNING','AFTERNOON','EVENING'));
