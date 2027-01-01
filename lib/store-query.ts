import { z } from "zod";

export const latitudeSchema = z.number().finite().min(-90).max(90);
export const longitudeSchema = z.number().finite().min(-180).max(180);
export const distanceKmSchema = z.number().finite().positive().max(50);
export const categoriesSchema = z
  .array(z.string().trim().min(1).max(50))
  .max(20);
export const querySchema = z
  .string()
  .trim()
  .max(100)
  .regex(/^[^\u0000-\u001f\u007f]*$/);
export const minRatingSchema = z.number().finite().min(0).max(5);
export const sortSchema = z.enum(["default", "distance", "rating"]);
const pageSchema = z.number().finite().int().min(1).max(10000);
const limitSchema = z.number().finite().int().min(1).max(100);

export const numericQuerySchema = z
  .string()
  .trim()
  .regex(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/)
  .pipe(z.coerce.number<string>().finite());
const integerQuerySchema = z
  .string()
  .trim()
  .regex(/^\d+$/)
  .pipe(z.coerce.number<string>().finite().int());

// GET /api/stores 반경은 km 단위이며, 문자열 전체를 검증한 후 숫자로 변환합니다.
export const paginationQuerySchema = z.object({
  page: integerQuerySchema.pipe(pageSchema).prefault("1"),
  limit: integerQuerySchema.pipe(limitSchema).prefault("20"),
});

export const storeQuerySchema = z
  .object({
    lat: numericQuerySchema.pipe(latitudeSchema).optional(),
    lng: numericQuerySchema.pipe(longitudeSchema).optional(),
    radius: numericQuerySchema.pipe(distanceKmSchema).prefault("5"),
    minRating: numericQuerySchema.pipe(minRatingSchema).prefault("0"),
    categories: z
      .string()
      .max(1019)
      .transform((value) => value.split(","))
      .pipe(categoriesSchema)
      .optional(),
    query: querySchema.optional(),
    sort: sortSchema.default("default"),
    ...paginationQuerySchema.shape,
  })
  .strict()
  .refine(({ lat, lng }) => (lat === undefined) === (lng === undefined), {
    message: "위도와 경도를 함께 제공해야 합니다.",
    path: ["lng"],
  });
