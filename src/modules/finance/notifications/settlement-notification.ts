// Nội dung thông báo quyết toán theo từng hành động, gửi cho bên còn lại của thao tác.
export type SettlementNotificationAudience = 'ADMIN' | 'FACILITY';

export interface SettlementNotificationInput {
  month: number;
  year: number;
  settlementCode: string;
  facilityPayoutAmount: unknown;
  reviewDisputeReason?: string | null;
  failureReason?: string | null;
  bankTransferOrderId?: string | null;
}

export interface SettlementNotificationMessage {
  audience: SettlementNotificationAudience;
  title: string;
  content: string;
}

const vnd = new Intl.NumberFormat('vi-VN');

function formatVnd(amount: unknown) {
  const value = Number(amount);
  return `${vnd.format(Number.isFinite(value) ? value : 0)} ₫`;
}

export function buildSettlementNotification(
  action: string,
  settlement: SettlementNotificationInput,
  facilityName: string,
): SettlementNotificationMessage {
  const period = `tháng ${settlement.month}/${settlement.year}`;
  const ref = `Mã bảng ${settlement.settlementCode}`;
  const payout = formatVnd(settlement.facilityPayoutAmount);
  switch (action) {
    case 'FACILITY_CONFIRMED_SETTLEMENT':
      return {
        audience: 'ADMIN',
        title: 'CSYT đã xác nhận bảng quyết toán',
        content: `${facilityName} đã xác nhận bảng quyết toán ${period} (${payout}). ${ref}. Bảng sẵn sàng để chuyển khoản.`,
      };
    case 'FACILITY_DISPUTED_SETTLEMENT':
      return {
        audience: 'ADMIN',
        title: 'CSYT báo sai lệch bảng quyết toán',
        content: `${facilityName} báo sai lệch bảng quyết toán ${period}. Lý do: ${settlement.reviewDisputeReason?.trim() || 'không ghi lý do'}. ${ref}.`,
      };
    case 'PREPARE_MONTHLY_SETTLEMENT':
      return {
        audience: 'FACILITY',
        title: 'Có bảng quyết toán cần xác nhận',
        content: `FamiDoc đã lập hoặc cập nhật bảng quyết toán ${period}, phần chi trả cho cơ sở là ${payout}. Vui lòng kiểm tra và xác nhận hoặc báo sai lệch. ${ref}.`,
      };
    case 'REOPEN_SETTLEMENT_REVIEW':
      return {
        audience: 'FACILITY',
        title: 'Bảng quyết toán được gửi lại để xác nhận',
        content: `Admin đã xem xét phản hồi và gửi lại bảng quyết toán ${period} (${payout}). Vui lòng kiểm tra lại số liệu. ${ref}.`,
      };
    case 'MARK_SETTLEMENT_FAILED':
      return {
        audience: 'FACILITY',
        title: 'Chi trả quyết toán chưa thành công',
        content: `Khoản chi trả ${period} (${payout}) chưa thành công. Lý do: ${settlement.failureReason?.trim() || 'không ghi lý do'}. ${ref}.`,
      };
    case 'CONFIRM_SETTLEMENT_TRANSFER':
      return {
        audience: 'FACILITY',
        title: 'FamiDoc đã chuyển khoản quyết toán',
        content: `FamiDoc đã chuyển ${payout} cho bảng quyết toán ${period}${settlement.bankTransferOrderId ? `, mã giao dịch ${settlement.bankTransferOrderId}` : ''}. ${ref}.`,
      };
    default:
      return {
        audience: 'FACILITY',
        title: 'Cập nhật quyết toán',
        content: `Bảng quyết toán ${period} có cập nhật mới. ${ref}.`,
      };
  }
}
