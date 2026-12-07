import type {
  FamilyUnit,
  Patient,
  PatientAllergy,
  PatientChronicCondition,
  PatientDocument,
  PatientDocumentType,
  PatientVerificationStatus,
  VitalSign,
} from '@prisma/client';
import type { CreatePatientDto } from '../../dtos/create-patient.dto';
import type { UpdatePatientDto } from '../../dtos/update-patient.dto';
import type { CreateAllergyDto } from '../../dtos/create-allergy.dto';
import type { CreateChronicConditionDto } from '../../dtos/create-chronic-condition.dto';
import type { UpdateChronicConditionDto } from '../../dtos/update-chronic-condition.dto';
import type { CreateVitalSignDto } from '../../dtos/create-vital-sign.dto';
import type { UpdateVitalSignDto } from '../../dtos/update-vital-sign.dto';

export interface CreatePatientDocumentRecordInput {
  documentName: string;
  documentType: PatientDocumentType;
  fileUrl: string;
  fileSizeKb: number;
  recordedDate: string;
  mimeType?: string | null;
  notes?: string | null;
}

export type SerializedPatientDocument = PatientDocument & {
  previewUrl?: string | null;
  downloadPath?: string;
};

export type PatientMembershipStatus =
  | 'AVAILABLE'
  | 'LOCKED_ACTIVE'
  | 'LOCKED_PENDING';

export interface PatientLockedContractInfo {
  id: string;
  contractNumber: string;
  careGroupName: string | null;
  doctorName: string | null;
  status: string;
}

export type PatientDetail = Patient & {
  allergies?: PatientAllergy[];
  chronicConditions?: PatientChronicCondition[];
  documents?: SerializedPatientDocument[];
  contractMembers?: Array<{
    contractId: string;
    contract: {
      id: string;
      contractNumber: string;
      careGroupName: string | null;
      contractStatus: string;
      doctor?: { doctorName?: string | null } | null;
    };
  }>;
  membershipStatus?: PatientMembershipStatus;
  lockedContract?: PatientLockedContractInfo | null;
};

export type SerializedVitalSign = Omit<
  VitalSign,
  'temperature' | 'bloodGlucose'
> & {
  temperature: number | null;
  bloodGlucose: number | null;
};

export type DuplicatePatientConflict = 'SELF' | 'SAME_PERSON';

export interface PatientDuplicateCriteria {
  checkSelf?: boolean;
  fullName?: string;
  dateOfBirth?: Date | null;
  excludePatientId?: string;
}

export interface VerifyPatientRecordInput {
  verificationStatus: PatientVerificationStatus;
  verifiedByUserId: string;
  verifiedAt: Date;
  verificationNote: string | null;
}

export type UpdatePatientRecordInput = UpdatePatientDto & {
  verificationStatus?: PatientVerificationStatus;
  verifiedByUserId?: string | null;
  verifiedAt?: Date | null;
  verificationNote?: string | null;
};

export const PATIENTS_REPOSITORY_TOKEN = Symbol('PATIENTS_REPOSITORY');

export interface IPatientsRepository {
  create(familyId: string, data: CreatePatientDto): Promise<Patient>;
  createWithActiveContractLock?(
    familyId: string,
    data: CreatePatientDto,
  ): Promise<Patient>;
  findActiveDuplicateByFamilyId?(
    familyId: string,
    criteria: PatientDuplicateCriteria,
  ): Promise<DuplicatePatientConflict | null>;
  createAndAttachToContract?(
    familyId: string,
    contractId: string,
    data: CreatePatientDto,
  ): Promise<Patient>;
  findActiveContractByFamilyId?(
    familyId: string,
  ): Promise<{ id: string; memberCount: number } | null>;
  countPatientsByFamilyId?(familyId: string): Promise<number>;
  countUnassignedPatientsByFamilyId?(familyId: string): Promise<number>;
  findOpenContractForPatient?(patientId: string): Promise<{
    id: string;
    contractNumber: string;
    careGroupName: string | null;
    contractStatus: string;
  } | null>;
  attachExistingPatientToContract?(
    familyId: string,
    contractId: string,
    patientId: string,
  ): Promise<void>;
  findById(id: string): Promise<PatientDetail | null>;
  findByFamilyId(familyId: string): Promise<Patient[]>;
  findAll(): Promise<Patient[]>;
  update(id: string, data: UpdatePatientRecordInput): Promise<Patient>;
  softDeactivate?(id: string): Promise<Patient>;
  verifyPatient?(id: string, data: VerifyPatientRecordInput): Promise<Patient>;
  isPatientUnderDoctorCare?(
    patientId: string,
    doctorUserId: string,
  ): Promise<boolean>;
  findFamilyUnitByRepresentativeUserId(
    representativeUserId: string,
  ): Promise<FamilyUnit | null>;
  findFamilyUnitById(id: string): Promise<FamilyUnit | null>;
  hasContractAccessToFamily?(
    familyId: string,
    actor: { id: string; role: 'DOCTOR' | 'HEALTHCARE_FACILITY' },
    patientId?: string,
  ): Promise<boolean>;
  addAllergy(
    patientId: string,
    data: CreateAllergyDto,
  ): Promise<PatientAllergy>;
  findAllergiesByPatientId(patientId: string): Promise<PatientAllergy[]>;
  findAllergyById?(allergyId: string): Promise<PatientAllergy | null>;
  deleteAllergy?(allergyId: string): Promise<PatientAllergy>;
  addChronicCondition?(
    patientId: string,
    data: CreateChronicConditionDto,
  ): Promise<PatientChronicCondition>;
  findChronicConditionsByPatientId?(
    patientId: string,
  ): Promise<PatientChronicCondition[]>;
  findChronicConditionById?(
    conditionId: string,
  ): Promise<PatientChronicCondition | null>;
  updateChronicCondition?(
    conditionId: string,
    data: UpdateChronicConditionDto,
  ): Promise<PatientChronicCondition>;
  deleteChronicCondition?(
    conditionId: string,
  ): Promise<PatientChronicCondition>;
  addDocument(
    patientId: string,
    data: CreatePatientDocumentRecordInput,
  ): Promise<PatientDocument>;
  findDocumentsByPatientId(patientId: string): Promise<PatientDocument[]>;
  findDocumentById?(documentId: string): Promise<PatientDocument | null>;
  deleteDocument?(documentId: string): Promise<PatientDocument>;
  addVitalSign?(
    patientId: string,
    data: CreateVitalSignDto,
    isAbnormalAlert: boolean,
  ): Promise<VitalSign>;
  findVitalSignsByPatientId?(
    patientId: string,
    sinceDate: Date,
  ): Promise<VitalSign[]>;
  findVitalSignById?(vitalId: string): Promise<VitalSign | null>;
  updateVitalSign?(
    vitalId: string,
    data: UpdateVitalSignDto,
    isAbnormalAlert: boolean,
  ): Promise<VitalSign>;
  deleteVitalSign?(vitalId: string): Promise<VitalSign>;
}
