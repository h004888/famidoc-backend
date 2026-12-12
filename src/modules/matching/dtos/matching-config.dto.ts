import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export type SystemOneQuestionType = 'score' | 'noul';
export type MatchingTieBreakerMode = 'FIT_AND_AREA_FIRST' | 'LOAD_BALANCE';

export class UpdateMatchingConfigDto {
  @ApiPropertyOptional({
    description: 'Bật/tắt đánh giá bằng model decision chuẩn System One',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    description:
      'URL endpoint chuẩn POST /v1/systemone (ví dụ http://localhost:11434/v1/systemone hoặc https://api.typesafe.ai/v1/systemone)',
    example: 'http://localhost:11434/v1/systemone',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  endpointUrl?: string;

  @ApiPropertyOptional({
    description: 'Tên model decision trên endpoint System One',
    example: 'd3:4b',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  modelName?: string;

  @ApiPropertyOptional({
    description: 'Kiểu câu hỏi gửi tới /v1/systemone',
    enum: ['score', 'noul'],
    example: 'score',
  })
  @IsOptional()
  @IsIn(['score', 'noul'])
  questionType?: SystemOneQuestionType;

  @ApiPropertyOptional({
    description:
      'API Key Bearer (không bắt buộc cho endpoint local như Ollama; để trống nếu không muốn thay đổi)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  apiKey?: string;

  @ApiPropertyOptional({
    description: 'Đặt true để xóa API Key đã lưu và chạy chế độ không xác thực',
    example: false,
  })
  @IsOptional()
  @IsBoolean()
  clearApiKey?: boolean;

  @ApiPropertyOptional({
    description: 'Timeout gọi API System One (ms)',
    example: 25000,
    minimum: 1000,
    maximum: 120000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1000)
  @Max(120000)
  timeoutMs?: number;

  @ApiPropertyOptional({
    description: 'Số lượng ứng viên tối đa gửi sang model đánh giá mỗi lượt',
    example: 10,
    minimum: 1,
    maximum: 30,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30)
  maxCandidates?: number;

  @ApiPropertyOptional({
    description:
      'Ngưỡng điểm phù hợp tối thiểu [0..1] trước khi fallback hàng chờ Admin',
    example: 0.6,
    minimum: 0,
    maximum: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  minFitThreshold?: number;

  @ApiPropertyOptional({
    description: 'Trọng số điểm phù hợp model [0..1]',
    example: 0.7,
    minimum: 0,
    maximum: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  fitWeight?: number;

  @ApiPropertyOptional({
    description: 'Trọng số độ trống slot đối tác [0..1]',
    example: 0.1,
    minimum: 0,
    maximum: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  vacancyWeight?: number;

  @ApiPropertyOptional({
    description: 'Chiến lược xếp hạng khi ưu tiên độ phù hợp hoặc chia đều slot',
    enum: ['FIT_AND_AREA_FIRST', 'LOAD_BALANCE'],
    example: 'FIT_AND_AREA_FIRST',
  })
  @IsOptional()
  @IsIn(['FIT_AND_AREA_FIRST', 'LOAD_BALANCE'])
  tieBreakerMode?: MatchingTieBreakerMode;

  @ApiPropertyOptional({
    description: 'Mặc định bật gợi ý quận/khu vực lân cận khi gia đình tìm bác sĩ',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  defaultIncludeNearbyAreas?: boolean;

  @ApiPropertyOptional({
    description: 'Trọng số độ gần địa chỉ khi dùng chấm điểm fallback [0..1]',
    example: 0.5,
    minimum: 0,
    maximum: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  fallbackAreaWeight?: number;

  @ApiPropertyOptional({
    description: 'Số lượng bác sĩ thay thế tối đa trả về ngoài Top 1 [0..10]',
    example: 3,
    minimum: 0,
    maximum: 10,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10)
  maxAlternatives?: number;

  @ApiPropertyOptional({
    description: 'Thời hạn hiệu lực của phiên matching (giờ) [1..168]',
    example: 24,
    minimum: 1,
    maximum: 168,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(168)
  sessionTtlHours?: number;

  @ApiPropertyOptional({
    description: 'Ngưỡng số ứng viên tối thiểu trước khi nới lỏng học vị [1..20]',
    example: 4,
    minimum: 1,
    maximum: 20,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  minCandidatesBeforeRelax?: number;

  @ApiPropertyOptional({
    description: 'Cho phép tự động nạp hồ sơ bệnh nền gia đình khi mở wizard',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  allowFamilyProfilePrefill?: boolean;

  @ApiPropertyOptional({
    description: 'Chỉ dẫn bổ sung cho AI khi chấm điểm ứng viên (tối đa 255 ký tự)',
    maxLength: 255,
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  promptInstruction?: string;

  @ApiPropertyOptional({
    description: 'Mô tả 5 mức điểm score (0..4) gửi cho AI',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(5)
  @ArrayMaxSize(5)
  @IsString({ each: true })
  @MaxLength(255, { each: true })
  scoreCriteriaDescriptions?: string[];
}

export class TestMatchingConfigDto {
  @ApiPropertyOptional({
    description:
      'URL endpoint /v1/systemone cần kiểm tra thử (mặc định dùng cấu hình hiện hành)',
    example: 'http://localhost:11434/v1/systemone',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  endpointUrl?: string;

  @ApiPropertyOptional({
    description: 'Tên model cần kiểm tra thử',
    example: 'd3:4b',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  modelName?: string;

  @ApiPropertyOptional({
    enum: ['score', 'noul'],
    example: 'score',
  })
  @IsOptional()
  @IsIn(['score', 'noul'])
  questionType?: SystemOneQuestionType;

  @ApiPropertyOptional({
    description: 'API Key thử nghiệm (tùy chọn)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  apiKey?: string;

  @ApiPropertyOptional({
    description: 'Bỏ qua API Key đã lưu khi test thử kết nối không cần khóa',
  })
  @IsOptional()
  @IsBoolean()
  clearApiKey?: boolean;

  @ApiPropertyOptional({
    description: 'Timeout test thử (ms)',
    example: 25000,
    minimum: 1000,
    maximum: 120000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1000)
  @Max(120000)
  timeoutMs?: number;
}

export class DiscoverSystemOneModelsQueryDto {
  @ApiPropertyOptional({
    description: 'Endpoint URL đang nhập để suy ra origin Ollama (/api/tags)',
    example: 'http://localhost:11434/v1/systemone',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  endpointUrl?: string;
}
