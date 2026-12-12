import { Prisma, type Complaint } from '@prisma/client';
export const COMPLAINT_CONTRACT_INCLUDE = {
  doctor: {
    include: {
      user: { select: { id: true, email: true, fullName: true } },
    },
  },
  facility: {
    include: {
      user: { select: { id: true, email: true, fullName: true } },
    },
  },
  familyUnit: {
    include: {
      representativeUser: { select: { id: true, fullName: true, email: true } },
    },
  },
} as const;
export const COMPLAINT_B2B_CONTRACT_INCLUDE = {
  facility: {
    include: {
      user: { select: { id: true, fullName: true, email: true } },
    },
  },
} as const;
export const COMPLAINT_INCLUDE = {
  contract: { include: COMPLAINT_CONTRACT_INCLUDE },
  b2bContract: { include: COMPLAINT_B2B_CONTRACT_INCLUDE },
  encounter: {
    select: {
      id: true,
      encounterType: true,
      encounterStatus: true,
      scheduledDate: true,
      scheduledTime: true,
      slotWindow: true,
      telehealthSession: {
        select: {
          startedAt: true,
          endedAt: true,
          durationSeconds: true,
          doctorJoinedAt: true,
          familyJoinedAt: true,
        },
      },
    },
  },
  complainantUser: { select: { id: true, fullName: true, role: true } },
  messages: {
    orderBy: { createdAt: 'asc' as const },
    include: {
      senderUser: { select: { id: true, fullName: true, role: true } },
    },
  },
} as const;
export const COMPLAINT_LIST_SELECT = {
  id: true,
  complaintCode: true,
  contractId: true,
  b2bContractId: true,
  encounterId: true,
  complaintCategory: true,
  description: true,
  evidenceAttachments: true,
  doctorResponse: true,
  doctorEvidenceAttachments: true,
  doctorRespondedAt: true,
  familyResponse: true,
  familyEvidenceAttachments: true,
  familyRespondedAt: true,
  status: true,
  facilityResponse: true,
  facilityReviewedAt: true,
  resolutionOutcome: true,
  resolutionNotes: true,
  resolvedAt: true,
  createdAt: true,
  updatedAt: true,
  complainantUser: { select: { id: true, fullName: true, role: true } },
  _count: { select: { messages: true } },
  contract: {
    select: {
      contractNumber: true,
      careGroupName: true,
      facility: { select: { facilityName: true } },
      doctor: { select: { doctorName: true } },
      familyUnit: {
        select: {
          representativeUser: { select: { id: true, fullName: true } },
        },
      },
    },
  },
  b2bContract: {
    select: {
      id: true,
      contractCode: true,
      status: true,
      platformCommissionRate: true,
      facilityRevenueRate: true,
      startDate: true,
      endDate: true,
      facility: {
        select: {
          id: true,
          facilityName: true,
          facilityTier: true,
        },
      },
    },
  },
} as const satisfies Prisma.ComplaintSelect;

export type ComplaintContract = Prisma.MedicalContractGetPayload<{
  include: typeof COMPLAINT_CONTRACT_INCLUDE;
}>;
export type ComplaintB2bContract = Prisma.B2bStaffingContractGetPayload<{
  include: typeof COMPLAINT_B2B_CONTRACT_INCLUDE;
}>;
export type ComplaintDetail = Prisma.ComplaintGetPayload<{
  include: typeof COMPLAINT_INCLUDE;
}>;
export type ComplaintListItem = Prisma.ComplaintGetPayload<{
  select: typeof COMPLAINT_LIST_SELECT;
}>;
export const COMPLAINTS_REPOSITORY_TOKEN = Symbol('IComplaintsRepository');
export interface ComplaintsSession {
  findContract(id: string): Promise<ComplaintContract | null>;
  findB2bContract?(id: string): Promise<ComplaintB2bContract | null>;
  createComplaintMessage?(
    data: Prisma.ComplaintMessageUncheckedCreateInput,
  ): Promise<{
    id: string;
    complaintId: string;
    senderUserId: string;
    senderRole: string;
    body: string;
    attachmentKeys: Prisma.JsonValue | null;
    createdAt: Date;
    senderUser: { id: string; fullName: string; role: string };
  }>;
  recordB2bComplaintEvent?(
    actorId: string,
    complaintId: string,
    action: string,
    b2bContract: ComplaintB2bContract,
  ): Promise<void>;
  listActiveAdminEmails?(): Promise<string[]>;
  encounterBelongsToContract(
    encounterId: string,
    contractId: string,
  ): Promise<boolean>;
  findEncounterForNoShowCheck?(encounterId: string): Promise<{
    id: string;
    encounterType: string;
    encounterStatus: string;
    scheduledDate: Date;
    scheduledTime: Date;
    slotWindow: string | null;
    familyConfirmedArrivalAt: Date | null;
  } | null>;
  findComplaintCodesByPrefix?(prefix: string): Promise<string[]>;
  /** Thời điểm Admin xác nhận (INVESTIGATE) khiếu nại, lấy từ nhật ký nghiệp vụ. */
  findInvestigatedAt?(complaintId: string): Promise<Date | null>;
  createComplaint(
    data: Prisma.ComplaintUncheckedCreateInput,
  ): Promise<Complaint>;
  findComplaint(id: string): Promise<ComplaintDetail | null>;
  listComplaints(
    where: Prisma.ComplaintWhereInput,
    skip: number,
    take: number,
  ): Promise<{ items: ComplaintListItem[]; total: number }>;
  updateComplaint(
    id: string,
    data: Prisma.ComplaintUncheckedUpdateInput,
  ): Promise<Complaint>;
  recordComplaintEvent(
    actorId: string,
    complaintId: string,
    action: string,
    contract: ComplaintContract,
    options?: { excludeFacilityAndDoctor?: boolean },
  ): Promise<void>;
  markEncounterDisputed(encounterId: string): Promise<void>;
  findDisputedEncounter?(encounterId: string): Promise<{
    id: string;
    contractId: string;
    encounterType: string;
    encounterStatus: string;
    doctorCompletedAt: Date | null;
  } | null>;
  /** Chỉ đổi khi ca còn DISPUTED; trả về true nếu đã cập nhật (để không hoàn lượt hai lần). */
  settleDisputedEncounter?(
    encounterId: string,
    status: 'NO_SHOW' | 'COMPLETED' | 'PENDING_RECORD',
    refund: { contractId: string; encounterType: string } | null,
  ): Promise<boolean>;
  /** Chuyển ca từ CONFIRMED/IN_PROGRESS/DISPUTED sang NO_SHOW và hoàn lượt (dùng cho lỗi nền tảng PLATFORM_SYSTEM_ERROR). */
  settlePlatformErrorEncounter?(
    encounterId: string,
    refund: { contractId: string; encounterType: string } | null,
  ): Promise<boolean>;
  /** Cấp hạn đặc cách khám bù (endDate + số ngày) cho hợp đồng; trả về hạn mới hoặc null nếu không tìm thấy hợp đồng. */
  grantMakeupGrace?(
    contractId: string,
    days: number,
    options?: { complaintId?: string; complaintCode?: string },
  ): Promise<Date | null>;
  /** Tự động xếp lịch khám bù sớm nhất cho ca NO_SHOW khi admin chọn khắc phục sự cố, và gửi thông báo cho cả Gia đình lẫn Bác sĩ. */
  scheduleMakeupEncounter?(
    missedEncounterId: string,
    options?: { complaintId?: string; complaintCode?: string },
  ): Promise<{
    makeupEncounterId: string;
    scheduledDate: Date;
    slotWindow: 'MORNING' | 'AFTERNOON' | 'EVENING';
  } | null>;
}
export interface IComplaintsRepository {
  transaction<T>(work: (session: ComplaintsSession) => Promise<T>): Promise<T>;
}
