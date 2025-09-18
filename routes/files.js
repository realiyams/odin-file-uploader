const express = require("express");
const router = express.Router();
// const multer = require("multer");
const path = require("path");
const fs = require("fs");
const { PrismaClient } = require("@prisma/client");
const supabase = require("../supabaseClient");

const prisma = new PrismaClient();

function ensureAuth(req, res, next) {
  if (req.isAuthenticated()) return next();
  res.redirect("/login");
}

function slugify(name) {
  return name.toLowerCase().replace(/\s+/g, "-");
}

// const storage = multer.diskStorage({
//   destination: "./uploads/",
//   filename: (req, file, cb) => {
//     cb(null, Date.now() + path.extname(file.originalname));
//   },
// });
// const upload = multer({ storage });

async function buildFolderPath(folderId) {
  const folder = await prisma.folder.findUnique({
    where: { id: folderId },
  });

  if (!folder) return "";

  if (!folder.parentId) return folder.slug;
  const parentPath = await buildFolderPath(folder.parentId);
  return `${parentPath}/${folder.slug}`;
}

async function getFullPath(item) {
  if (item.type === "folder") {
    return await buildFolderPath(item.id);
  } else if (item.type === "file") {
    const folderPath = item.folderId ? await buildFolderPath(item.folderId) : "";
    return folderPath ? `${folderPath}/${item.slug}` : item.slug;
  }
}

async function deleteFolderRecursive(folderId, userId) {
  const folder = await prisma.folder.findUnique({
    where: { id: folderId },
    include: {
      files: true,
      children: true,
    },
  });

  if (!folder || folder.userId !== userId) return;

  for (const file of folder.files) {
    const filePath = path.join(__dirname, "../uploads", file.storedName);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
    await prisma.file.delete({ where: { id: file.id } });
  }

  for (const child of folder.children) {
    await deleteFolderRecursive(child.id, userId);
  }

  await prisma.folder.delete({ where: { id: folderId } });
}

async function buildBreadcrumbArray(folder) {
  const parts = [];
  let current = folder;
  while (current) {
    parts.unshift({ name: current.name, slug: current.slug });
    if (!current.parentId) break;
    current = await prisma.folder.findUnique({ where: { id: current.parentId } });
  }
  return parts;
}

/* ---------------- DASHBOARD ---------------- */

router.get(/^\/dashboard\/?(.*)$/, ensureAuth, async (req, res) => {
  const rawPath = req.params[0] || "";
  const pathParts = rawPath.split("/").filter(Boolean);

  let breadcrumbs = [{ name: "Dashboard", slug: "" }];

  if (pathParts.length === 0) {
    const folders = await prisma.folder.findMany({
      where: { userId: req.user.id, parentId: null },
    });
    const files = await prisma.file.findMany({
      where: { userId: req.user.id, folderId: null },
    });
    let items = [
      ...folders.map(f => ({ type: "folder", ...f })),
      ...files.map(f => ({ type: "file", ...f })),
    ];

    items = await Promise.all(items.map(async item => ({
      ...item,
      fullPath: await getFullPath(item)
    })));

    return res.render("dashboard", { user: req.user, currentFolder: null, items, breadcrumbs });
  }

  let parentId = null;
  let currentFolder = null;

  for (let i = 0; i < pathParts.length; i++) {
    const slug = pathParts[i];

    if (i === pathParts.length - 1) {
      const file = await prisma.file.findFirst({
        where: { slug, userId: req.user.id, folderId: parentId },
      });
      if (file) {
        let currentFolder = null;
        let parentFolderPath = "";
        if (file.folderId) {
          currentFolder = await prisma.folder.findUnique({ where: { id: file.folderId } });
          parentFolderPath = await getFullPath({ ...currentFolder, type: "folder" });
        }

        const fileFullPath = await getFullPath({ ...file, type: "file" });

        return res.render("file-detail", {
          user: req.user,
          file,
          fileFullPath,
          currentFolder,
          parentFolderPath,
        });
      }
    }

    currentFolder = await prisma.folder.findFirst({
      where: { slug, userId: req.user.id, parentId },
    });

    if (!currentFolder) return res.status(404).send("Path not found");

    parentId = currentFolder.id;
  }

  const folders = await prisma.folder.findMany({
    where: { userId: req.user.id, parentId: currentFolder?.id || null }
  });
  const files = await prisma.file.findMany({
    where: { userId: req.user.id, folderId: currentFolder?.id || null }
  });

  let items = [
    ...folders.map(f => ({ type: "folder", ...f })),
    ...files.map(f => ({ type: "file", ...f }))
  ];

  items = await Promise.all(items.map(async item => ({
    ...item,
    fullPath: await getFullPath(item)
  })));

  const folderCrumbs = await buildBreadcrumbArray(currentFolder);
  breadcrumbs = breadcrumbs.concat(folderCrumbs);

  res.render("dashboard", { user: req.user, currentFolder, items, breadcrumbs });
});

/* ---------------- FOLDER CRUD ---------------- */

router.post("/dashboard/folder/new", ensureAuth, async (req, res) => {
  const { name, parentFolderId } = req.body;
  const slug = slugify(name);

  await prisma.folder.create({
    data: {
      name,
      slug,
      userId: req.user.id,
      parentId: parentFolderId ? Number(parentFolderId) : null,
    },
  });

  if (parentFolderId) {
    const currentPath = await buildFolderPath(Number(parentFolderId));
    res.redirect(`/dashboard/${currentPath}`);
  } else {
    res.redirect("/dashboard");
  }
});

router.post("/dashboard/folder/:id/edit", ensureAuth, async (req, res) => {
  const folderId = Number(req.params.id);
  const { name } = req.body;
  const slug = slugify(name);

  await prisma.folder.update({
    where: { id: folderId },
    data: { name, slug },
  });

  const folder = await prisma.folder.findUnique({ where: { id: folderId } });

  let redirectPath = "/dashboard";
  if (folder.parentId) {
    redirectPath = await buildFolderPath(folder.parentId);
    redirectPath = `/dashboard/${redirectPath}`;
  }

  res.redirect(redirectPath);
});

router.post("/dashboard/folder/:id/delete", ensureAuth, async (req, res) => {
  const folderId = Number(req.params.id);

  const folder = await prisma.folder.findUnique({
    where: { id: folderId },
  });

  if (!folder || folder.userId !== req.user.id) {
    return res.status(404).send("Folder not found");
  }

  let redirectPath = "/dashboard";
  if (folder.parentId) {
    const parentPath = await buildFolderPath(folder.parentId);
    redirectPath = `/dashboard/${parentPath}`;
  }

  await deleteFolderRecursive(folderId, req.user.id);

  res.redirect(redirectPath);
});

// /* ---------------- FILE CRUD ---------------- */

router.post("/dashboard/upload", ensureAuth, async (req, res) => {
  try {
    const uploadedFile = req.files?.file;
    if (!uploadedFile) return res.status(400).send("No file uploaded");

    const allowedTypes = ["image/jpeg", "image/png", "application/pdf"];
    if (!allowedTypes.includes(uploadedFile.mimetype)) {
      return res.status(400).send("File type not allowed");
    }

    const MAX_SIZE = 5 * 1024 * 1024;
    if (uploadedFile.size > MAX_SIZE) {
      return res.status(400).send("File too large, max 5MB");
    }

    const folderId = req.body?.folderId || null;

    const slug = slugify(path.parse(uploadedFile.name).name);

    const filePath = `${Date.now()}-${uploadedFile.name}`;
    const { data, error } = await supabase.storage
      .from("uploads")
      .upload(filePath, uploadedFile.data, { contentType: uploadedFile.mimetype, upsert: true });

    if (error) return res.status(500).send(error.message);

    await prisma.file.create({
      data: {
        filename: uploadedFile.name,
        storedName: filePath,
        slug,
        filepath: filePath,
        mimetype: uploadedFile.mimetype,
        size: uploadedFile.size,
        userId: req.user.id,
        folderId: folderId ? Number(folderId) : null,
      },
    });

    let redirectPath = "/dashboard";
    if (folderId) {
      const folderPath = await buildFolderPath(Number(folderId));
      redirectPath = `/dashboard/${folderPath}`;
    }

    res.redirect(redirectPath);
  } catch (err) {
    console.error(err);
    res.status(500).send("Upload failed");
  }
});

router.post("/dashboard/file/:id/delete", ensureAuth, async (req, res) => {
  const fileId = Number(req.params.id);
  const file = await prisma.file.findUnique({ where: { id: fileId } });

  if (file) {
    const { error } = await supabase.storage
      .from("uploads")
      .remove([file.storedName]);

    if (error) console.error("Supabase delete error:", error);

    await prisma.file.delete({ where: { id: file.id } });
  }

  let redirectPath = "/dashboard";
  if (file?.folderId) {
    const folderPath = await buildFolderPath(file.folderId);
    redirectPath = `/dashboard/${folderPath}`;
  }

  res.redirect(redirectPath);
});

router.get(/^\/download\/(.*)$/, ensureAuth, async (req, res) => {
  const pathParts = req.params[0].split("/").filter(Boolean);
  const fileSlug = pathParts.pop();

  let parentId = null;
  for (const slug of pathParts) {
    const folder = await prisma.folder.findFirst({
      where: { slug, userId: req.user.id, parentId },
    });
    if (!folder) return res.status(404).send("Folder not found");
    parentId = folder.id;
  }

  const file = await prisma.file.findFirst({
    where: { slug: fileSlug, userId: req.user.id, folderId: parentId },
  });

  if (!file) return res.status(404).send("File not found");

  const { data: urlData, error } = await supabase.storage
    .from("uploads")
    .createSignedUrl(file.storedName, 60);

  if (error) return res.status(500).send(error.message);

  res.redirect(urlData.signedUrl);
});

module.exports = router;