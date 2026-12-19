import {
  buildFacilityLegalSnapshot,
  isFacilityLegalSnapshotEqual,
  type FacilityLegalSnapshotInput,
} from '../utils/facility-legal-snapshot.util';

describe('facility-legal-snapshot.util', () => {
  const baseInput: FacilityLegalSnapshotInput = {
    facilityName: '  Phòng khám Đa khoa An Sinh ',
    representativeName: ' Nguyễn Văn A ',
    licenseNumber: '08921/BYT-GPHĐ',
    licenseIssuer: 'Sở Y tế TP.HCM',
    licenseDate: new Date('2024-05-10T00:00:00.000Z'),
    taxCode: '0102030405',
    hotline: '02838229999',
    address: '123 Lê Lợi, Phường Bến Thành, TP.HCM',
    provinceName: 'TP.HCM',
    wardName: 'Phường Bến Thành',
    bankName: 'Vietcombank',
    bankBin: '970436',
    bankCode: 'vcb',
    bankAccountNumber: '0011002233445',
    bankAccountHolder: 'PHONG KHAM AN SINH',
    avatarKey: 'avatars/fac-1.png',
    operatingEntries: [
      { id: 'op-2', fileKey: 'facility-legal/1/op-2.pdf' },
      { id: 'op-1', fileKey: 'facility-legal/1/op-1.pdf' },
    ],
    businessEntries: [{ id: 'biz-1', fileKey: 'facility-legal/1/biz-1.pdf' }],
  };

  it('returns true when normalized fields and documents are identical regardless of doc order', () => {
    const snapshot = buildFacilityLegalSnapshot(baseInput);
    const reordered = buildFacilityLegalSnapshot({
      ...baseInput,
      facilityName: 'Phòng khám Đa khoa An Sinh',
      licenseDate: '2024-05-10',
      bankCode: 'VCB',
      operatingEntries: [
        { id: 'op-1', fileKey: 'facility-legal/1/op-1.pdf' },
        { id: 'op-2', fileKey: 'facility-legal/1/op-2.pdf' },
      ],
    });

    expect(isFacilityLegalSnapshotEqual(snapshot, reordered)).toBe(true);
  });

  it('returns false when any text, date, bank, or area field changes', () => {
    const snapshot = buildFacilityLegalSnapshot(baseInput);
    const changed = buildFacilityLegalSnapshot({
      ...baseInput,
      licenseNumber: '08922/BYT-GPHĐ',
    });

    expect(isFacilityLegalSnapshotEqual(snapshot, changed)).toBe(false);
  });

  it('returns false when an operating or business document is added or removed', () => {
    const snapshot = buildFacilityLegalSnapshot(baseInput);
    const deletedDoc = buildFacilityLegalSnapshot({
      ...baseInput,
      operatingEntries: [{ id: 'op-1', fileKey: 'facility-legal/1/op-1.pdf' }],
    });
    const addedDoc = buildFacilityLegalSnapshot({
      ...baseInput,
      businessEntries: [
        ...baseInput.businessEntries,
        { id: 'biz-2', fileKey: 'facility-legal/1/biz-2.pdf' },
      ],
    });

    expect(isFacilityLegalSnapshotEqual(snapshot, deletedDoc)).toBe(false);
    expect(isFacilityLegalSnapshotEqual(snapshot, addedDoc)).toBe(false);
  });

  it('returns false when avatarKey changes or snapshot is missing', () => {
    const snapshot = buildFacilityLegalSnapshot(baseInput);
    const changedAvatar = buildFacilityLegalSnapshot({
      ...baseInput,
      avatarKey: 'avatars/fac-1-new.png',
    });

    expect(isFacilityLegalSnapshotEqual(snapshot, changedAvatar)).toBe(false);
    expect(isFacilityLegalSnapshotEqual(null, snapshot)).toBe(false);
  });
});
