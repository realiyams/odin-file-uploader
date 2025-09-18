/*
  Warnings:

  - Added the required column `slug` to the `File` table without a default value. This is not possible if the table is not empty.
  - Added the required column `slug` to the `Folder` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE "public"."File" ADD COLUMN     "slug" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "public"."Folder" ADD COLUMN     "slug" TEXT NOT NULL;
