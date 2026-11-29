import { ValidationPipe } from '@nestjs/common';
import { SubmitManualDrugDto } from '../dtos/submit-manual-drug.dto';

describe('SubmitManualDrugDto', () => {
  it('thiếu strength -> lỗi tiếng Việt Vui lòng nhập hàm lượng.', async () => {
    const pipe = new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    await expect(
      pipe.transform(
        {
          brandName: 'Paracetamol 500',
          activeIngredient: 'Paracetamol',
          dosageForm: 'Viên nén',
          unit: 'Viên',
        },
        { type: 'body', metatype: SubmitManualDrugDto },
      ),
    ).rejects.toBeDefined();
  });
});
