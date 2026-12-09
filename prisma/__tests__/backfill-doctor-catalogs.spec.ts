import {
  parseLegacyDegreeAndTitle,
  parseLegacySpecialties,
} from '../backfill-doctor-catalogs';

describe('backfill-doctor-catalogs', () => {
  describe('parseLegacyDegreeAndTitle', () => {
    it('extracts both academicTitleCode and degreeCode when doctorDegree is PGS and academicTitle is "PGS. TS. Bác sĩ"', () => {
      expect(parseLegacyDegreeAndTitle('PGS', 'PGS. TS. Bác sĩ')).toEqual({
        academicTitleCode: 'PGS',
        degreeCode: 'TS',
      });
    });

    it('returns nulls safely when both doctorDegree and academicTitle are null', () => {
      expect(parseLegacyDegreeAndTitle(null, null)).toEqual({
        academicTitleCode: null,
        degreeCode: null,
      });
    });
  });

  describe('parseLegacySpecialties', () => {
    it('parses compound specialty string into primary and secondary codes', () => {
      expect(
        parseLegacySpecialties('Cơ Xương Khớp & Phục hồi chức năng'),
      ).toEqual([
        { code: 'RHEUMATOLOGY', isPrimary: true },
        { code: 'REHABILITATION', isPrimary: false },
      ]);
    });

    it('maps legacy noisy specialty string to normalized code', () => {
      expect(parseLegacySpecialties('Y học gia đình - dữ liệu giả')).toEqual([
        { code: 'FAMILY_MEDICINE', isPrimary: true },
      ]);
    });
  });
});
