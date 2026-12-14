import asyncio
import json
import re
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from bs4 import BeautifulSoup
from crawl4ai import AsyncWebCrawler, BrowserConfig, CrawlerRunConfig

# Mapping từ tên/từ khóa chuyên khoa thực tế sang 14 mã medical_specialties chuẩn trong DB
SPECIALTY_RULES = [
    ("Y học gia đình", "FAMILY_MEDICINE"),
    ("Nội tổng hợp", "INTERNAL_MEDICINE"),
    ("Nội tổng quát", "INTERNAL_MEDICINE"),
    ("Nội khoa", "INTERNAL_MEDICINE"),
    ("Khám bệnh", "INTERNAL_MEDICINE"),
    ("Nhi", "PEDIATRICS"),
    ("Sơ sinh", "PEDIATRICS"),
    ("Tim mạch", "CARDIOLOGY"),
    ("Nội tiết", "ENDOCRINOLOGY"),
    ("Đái tháo đường", "ENDOCRINOLOGY"),
    ("Hô hấp", "PULMONOLOGY"),
    ("Phổi", "PULMONOLOGY"),
    ("Tiêu hóa", "INTERNAL_MEDICINE"),
    ("Tiêu hoá", "INTERNAL_MEDICINE"),
    ("Gan mật", "INTERNAL_MEDICINE"),
    ("Thần kinh", "INTERNAL_MEDICINE"),
    ("Da liễu", "DERMATOLOGY"),
    ("Cơ xương khớp", "RHEUMATOLOGY"),
    ("Chấn thương chỉnh hình", "RHEUMATOLOGY"),
    ("Sản", "OBSTETRICS_GYNECOLOGY"),
    ("Phụ khoa", "OBSTETRICS_GYNECOLOGY"),
    ("Tai Mũi Họng", "ENT"),
    ("Lão khoa", "GERIATRICS"),
    ("Phục hồi chức năng", "REHABILITATION"),
    ("Tâm thần", "PSYCHIATRY"),
    ("Y học cổ truyền", "TRADITIONAL_MEDICINE"),
]


def parse_academic_and_degree(text: str) -> tuple[str | None, str | None, str]:
    t = text.upper()
    academic = None
    if "GIÁO SƯ" in t or re.search(r"\bGS\b", t):
        if "PHÓ GIÁO SƯ" in t or re.search(r"\bPGS\b", t):
            academic = "PGS"
        else:
            academic = "GS"

    degree = "BS"
    if "TIẾN SĨ" in t or re.search(r"\bTS\b", t):
        degree = "TS"
    elif "CHUYÊN KHOA II" in t or "CKII" in t or "CK2" in t:
        degree = "CKII"
    elif "CHUYÊN KHOA I" in t or "CKI" in t or "CK1" in t:
        degree = "CKI"
    elif "THẠC SĨ" in t or re.search(r"\bTHS\b", t):
        degree = "THS"
    elif "NỘI TRÚ" in t or "BSNT" in t:
        degree = "BSNT"

    parts = []
    if academic:
        parts.append(academic)
    degree_label = {
        "TS": "TS.BS",
        "CKII": "BS.CKII",
        "CKI": "BS.CKI",
        "THS": "ThS.BS",
        "BSNT": "BSNT",
        "BS": "BS",
    }[degree]
    parts.append(degree_label)
    return academic, degree, ".".join(parts) if academic else degree_label


def infer_clinical_tier(exp_years: int, academic: str | None, degree: str | None) -> str:
    if exp_years >= 10 or academic in ("GS", "PGS") or degree in ("TS", "CKII"):
        return "SENIOR"
    if exp_years >= 3 or degree in ("THS", "CKI", "BSNT"):
        return "STANDARD"
    return "JUNIOR"


def map_specialties(raw_specialty: str) -> list[str]:
    codes: list[str] = []
    low = raw_specialty.lower()
    for kw, code in SPECIALTY_RULES:
        if kw.lower() in low and code not in codes:
            codes.append(code)
    if not codes:
        codes.append("INTERNAL_MEDICINE")
    return codes


def clean_text(s: str | None) -> str:
    if not s:
        return ""
    return re.sub(r"\s+", " ", s).strip()


def normalize_phone(raw: str) -> str:
    digits = re.sub(r"\D", "", raw)
    if digits.startswith("84"):
        return "+" + digits
    if digits.startswith("0"):
        return "+84" + digits[1:]
    return "+84" + digits if digits else "+842439743556"


def is_valid_image_url(url: str | None) -> bool:
    if not url or not url.startswith("http"):
        return False
    low = url.lower()
    bad = ("logo", "icon", "i-customer", "i-faq", "i-calendar", "banner", "hotline", "account-circle", ".svg")
    if any(b in low for b in bad):
        return False
    try:
        req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=8) as resp:
            return 200 <= resp.status < 400
    except Exception:
        return False


def get_og_image(soup: BeautifulSoup) -> str:
    og = soup.select_one('meta[property="og:image"]')
    if og:
        val = (og.get("content") or "").strip()
        if val.startswith("http"):
            return val
    return ""


def extract_vinmec_facilities(html: str) -> list[dict[str, Any]]:
    soup = BeautifulSoup(html, "html.parser")
    facilities = []
    seen = set()
    keep_keywords = ("times city", "central park", "đà nẵng", "nha trang")
    for a in soup.select('a[href*="/vie/co-so-y-te/benh-vien-"]'):
        name = re.sub(r"\s*Xem thêm\s*$", "", clean_text(a.get_text())).strip()
        if not name or len(name) < 10 or name in seen:
            continue
        if not any(k in name.lower() for k in keep_keywords):
            continue
        parent = a.find_parent(["div", "li", "article", "section"])
        block_text = clean_text(parent.get_text(" | ")) if parent else ""
        addr = ""
        phone = ""
        img_url = ""
        if parent:
            for img in parent.select("img"):
                src = img.get("src") or ""
                if "/static/" in src and "icon" not in src.lower():
                    img_url = src if src.startswith("http") else "https://www.vinmec.com" + src
                    break
        for seg in block_text.split(" | "):
            seg_c = clean_text(seg)
            if not addr and any(k in seg_c for k in ("Việt Nam", "Phường", "Quận", "Đường", "Phố")) and name not in seg_c:
                addr = seg_c
            m_phone = re.search(r"0\d{2,3}[\s\.\-]?\d{3,4}[\s\.\-]?\d{3,4}", seg_c)
            if m_phone and not phone:
                phone = normalize_phone(m_phone.group(0))
        if name and addr:
            seen.add(name)
            facilities.append({
                "source": "vinmec.com",
                "sourceUrl": a.get("href") if str(a.get("href")).startswith("http") else "https://www.vinmec.com" + str(a.get("href")),
                "facilityName": name,
                "address": addr,
                "hotline": phone or "+842439743556",
                "facilityTierCode": "CLINIC_PREMIUM",
                "avatarUrl": img_url,
            })
    return facilities


def extract_tamanh_facilities(html: str) -> list[dict[str, Any]]:
    soup = BeautifulSoup(html, "html.parser")
    facilities = []
    seen = set()
    keep = ("Tâm Anh Hà Nội", "Tâm Anh TP.HCM", "Tâm Anh Quận 8")
    fallback_img = "https://tamanhhospital.vn/wp-content/uploads/2020/12/banner-chuyen-gia-bac-si-desk.jpg"
    for h3 in soup.select("h3"):
        name = clean_text(h3.get_text())
        if not any(k in name for k in keep) or name in seen:
            continue
        parent = h3.find_parent(["div", "section", "article"])
        block_text = clean_text(parent.get_text(" | ")) if parent else ""
        addr = ""
        phone = ""
        for seg in block_text.split(" | "):
            seg_c = clean_text(seg).lstrip("| ").strip()
            if not addr and any(k in seg_c for k in ("Phố", "Đường", "Phường", "Quận", "TP.", "Hà Nội", "HCM")) and name not in seg_c and "Xem bản đồ" not in seg_c:
                addr = seg_c
            m_phone = re.search(r"0\d{2,3}[\s\.\-]?\d{3,4}[\s\.\-]?\d{3,4}", seg_c)
            if m_phone and not phone:
                phone = normalize_phone(m_phone.group(0))
        if addr:
            seen.add(name)
            facilities.append({
                "source": "tamanhhospital.vn",
                "sourceUrl": "https://tamanhhospital.vn/lien-he/",
                "facilityName": name,
                "address": addr,
                "hotline": phone or "+842471066858",
                "facilityTierCode": "CLINIC_PREMIUM",
                "avatarUrl": fallback_img,
            })
    return facilities


def extract_vinmec_doctor_detail(html: str, url: str) -> dict[str, Any] | None:
    soup = BeautifulSoup(html, "html.parser")
    h1 = soup.select_one("h1")
    name = clean_text(h1.get_text()) if h1 else ""
    if not name and soup.title:
        name = clean_text(soup.title.get_text()).split("|")[0].strip()
    if not name or len(name) < 4:
        return None

    avatar = ""
    for img in soup.select("img"):
        src = img.get("src") or ""
        if "/static/" in src and ("small_" in src or "uploads" in src) and "logo" not in src.lower() and "icon" not in src.lower():
            avatar = src if src.startswith("http") else "https://www.vinmec.com" + src
            break

    text_blocks = [clean_text(el.get_text(" ")) for el in soup.select("p, li, div, h2, h3")]
    def get_section_after(label: str) -> str:
        for i, line in enumerate(text_blocks):
            if line == label and i + 1 < len(text_blocks):
                return text_blocks[i + 1]
        return ""

    acad_raw = " ".join(l for l in text_blocks[:40] if len(l) < 80 and any(k in l for k in ("Giáo sư", "Phó giáo sư", "Tiến sĩ", "Thạc sĩ", "Bác sĩ")))
    academic_code, degree_code, title_label = parse_academic_and_degree(acad_raw or name)
    clean_name = re.sub(r"^(Giáo sư|Phó giáo sư|Tiến sĩ|Thạc sĩ|Bác sĩ chuyên khoa [I]{1,2}|Bác sĩ|GS|PGS|TS|ThS|BS|CKI|CKII)[.,\s]+", "", name, flags=re.IGNORECASE).strip()
    clean_name = re.sub(r"^(Giáo sư|Phó giáo sư|Tiến sĩ|Thạc sĩ|Bác sĩ chuyên khoa [I]{1,2}|Bác sĩ|GS|PGS|TS|ThS|BS|CKI|CKII)[.,\s]+", "", clean_name, flags=re.IGNORECASE).strip()

    specialty = get_section_after("Chuyên khoa") or "Nội tổng quát"
    workplace = get_section_after("Nơi làm việc") or "Bệnh viện Đa khoa Quốc tế Vinmec Times City"
    m_exp = re.search(r"(\d+)", get_section_after("Số năm kinh nghiệm"))
    exp_years = int(m_exp.group(1)) if m_exp else (15 if academic_code or degree_code in ("TS", "CKII") else 8)

    bio = ""
    for p in soup.select("p"):
        pt = clean_text(p.get_text())
        if len(pt) >= 80 and any(k in pt.lower() for k in ("bác sĩ", "kinh nghiệm", "gs", "pgs", "ts")):
            bio = pt[:600]
            break
    if not bio:
        bio = f"{title_label} {clean_name} - Chuyên khoa {specialty}, công tác tại {workplace}."

    return {
        "source": "vinmec.com",
        "sourceUrl": url,
        "doctorName": clean_name,
        "academicTitleCode": academic_code,
        "degreeCode": degree_code,
        "academicTitleLabel": title_label,
        "clinicalTier": infer_clinical_tier(exp_years, academic_code, degree_code),
        "specialty": specialty,
        "specialtyCodes": map_specialties(specialty),
        "experienceYears": exp_years,
        "bio": bio,
        "avatarUrl": avatar,
        "workplace": workplace,
    }


def extract_tamanh_doctor_detail(html: str, url: str, card_avatars: dict[str, str]) -> dict[str, Any] | None:
    soup = BeautifulSoup(html, "html.parser")
    h1 = soup.select_one("h1")
    raw_name = clean_text(h1.get_text()) if h1 else ""
    if not raw_name:
        return None

    page_title = clean_text(soup.title.get_text()) if soup.title else ""
    academic_code, degree_code, title_label = parse_academic_and_degree(raw_name + " " + page_title)
    clean_name = raw_name
    if "." in raw_name:
        tokens = raw_name.split()
        name_tokens = [tk for tk in tokens if "." not in tk and tk.upper() not in ("TTND", "TTƯT", "GS", "PGS", "TS", "THS", "BS", "BSCC", "CKI", "CKII", "BSNT")]
        if name_tokens:
            clean_name = " ".join(name_tokens).title()

    # Ưu tiên ảnh từ card danh sách hoặc og:image, loại bỏ hoàn toàn icon/logo
    avatar = card_avatars.get(url.rstrip("/"), "") or get_og_image(soup)
    if not avatar or "logo" in avatar.lower() or "i-" in avatar.lower():
        for img in soup.select("img"):
            src = img.get("data-src") or img.get("src") or ""
            if "/wp-content/uploads/" in src and not any(b in src.lower() for b in ("logo", "icon", "banner", "hotline", "i-customer", "i-faq", "i-calendar")):
                avatar = src
                break

    specialty = "Nội tổng hợp"
    workplace = "Bệnh viện Đa khoa Tâm Anh Hà Nội"
    bio = ""
    for a in soup.select('a[href*="/chuyen-khoa/"]'):
        at = clean_text(a.get_text())
        if at and len(at) < 80 and at != "Chuyên khoa":
            specialty = at
            break
    for p in soup.select("p"):
        pt = clean_text(p.get_text())
        if not bio and len(pt) >= 80 and any(k in pt.lower() for k in ("bác sĩ", "kinh nghiệm", "chuyên")):
            bio = pt[:600]
        if "Tâm Anh TP" in pt or "Tân Bình" in pt:
            workplace = "Bệnh viện Đa khoa Tâm Anh TP.HCM"
        elif "Quận 8" in pt:
            workplace = "Bệnh viện Đa khoa Tâm Anh Quận 8"

    exp_years = 15 if academic_code or degree_code in ("TS", "CKII") else 8
    m_exp = re.search(r"(\d{1,2})\s+năm", bio.lower())
    if m_exp:
        exp_years = int(m_exp.group(1))
    if not bio:
        bio = f"{title_label} {clean_name} - {specialty}, công tác tại {workplace}."

    return {
        "source": "tamanhhospital.vn",
        "sourceUrl": url,
        "doctorName": clean_name,
        "academicTitleCode": academic_code,
        "degreeCode": degree_code,
        "academicTitleLabel": title_label,
        "clinicalTier": infer_clinical_tier(exp_years, academic_code, degree_code),
        "specialty": specialty,
        "specialtyCodes": map_specialties(specialty),
        "experienceYears": exp_years,
        "bio": bio,
        "avatarUrl": avatar,
        "workplace": workplace,
    }


def extract_phuongdong_doctor_detail(html: str, url: str) -> dict[str, Any] | None:
    soup = BeautifulSoup(html, "html.parser")
    h2 = soup.select_one("h2")
    raw_name = clean_text(h2.get_text()) if h2 else ""
    if not raw_name and soup.title:
        raw_name = clean_text(soup.title.get_text()).split("-")[0].strip()
    if not raw_name or len(raw_name) < 4:
        return None

    clean_name = raw_name.title() if raw_name.isupper() else raw_name
    avatar = get_og_image(soup)
    page_text = clean_text(soup.get_text(" "))
    academic_code, degree_code, title_label = parse_academic_and_degree(page_text[:1500])

    bio = ""
    for p in soup.select("p"):
        pt = clean_text(p.get_text())
        if len(pt) >= 80 and any(k in pt.lower() for k in ("kinh nghiệm", "bác sĩ", "chuyên khoa", "bệnh viện")):
            bio = pt[:600]
            break
    if not bio:
        bio = f"{title_label} {clean_name} - Công tác tại Bệnh viện Đa khoa Phương Đông."

    specialty = "Nội tổng quát"
    for kw, _ in SPECIALTY_RULES:
        if kw.lower() in (bio + " " + page_text[:1200]).lower():
            specialty = kw
            break

    m_exp = re.search(r"(\d{1,2})\s+năm", bio.lower())
    exp_years = int(m_exp.group(1)) if m_exp else (15 if academic_code or degree_code in ("TS", "CKII") else 7)

    return {
        "source": "benhvienphuongdong.vn",
        "sourceUrl": url,
        "doctorName": clean_name,
        "academicTitleCode": academic_code,
        "degreeCode": degree_code,
        "academicTitleLabel": title_label,
        "clinicalTier": infer_clinical_tier(exp_years, academic_code, degree_code),
        "specialty": specialty,
        "specialtyCodes": map_specialties(specialty),
        "experienceYears": exp_years,
        "bio": bio,
        "avatarUrl": avatar,
        "workplace": "Bệnh viện Đa khoa Phương Đông",
    }


def extract_thucuc_doctor_detail(html: str, url: str) -> dict[str, Any] | None:
    soup = BeautifulSoup(html, "html.parser")
    h1 = soup.select_one("h1")
    clean_name = clean_text(h1.get_text()) if h1 else ""
    if not clean_name or len(clean_name) < 4:
        return None

    avatar = get_og_image(soup)
    page_text = clean_text(soup.get_text(" "))
    academic_code, degree_code, title_label = parse_academic_and_degree(page_text[:1500])

    bio = ""
    for p in soup.select("p"):
        pt = clean_text(p.get_text())
        if len(pt) >= 80 and any(k in pt.lower() for k in ("bác sĩ", "kinh nghiệm", "chuyên", "bệnh viện")):
            bio = pt[:600]
            break
    if not bio:
        bio = f"{title_label} {clean_name} - Công tác tại Bệnh viện Đa khoa Quốc tế Thu Cúc TCI."

    specialty = "Nội tổng quát"
    for kw, _ in SPECIALTY_RULES:
        if kw.lower() in (url.replace("-", " ") + " " + bio).lower():
            specialty = kw
            break

    m_exp = re.search(r"(\d{1,2})\s+năm", bio.lower())
    exp_years = int(m_exp.group(1)) if m_exp else (15 if academic_code or degree_code in ("TS", "CKII") else 8)

    return {
        "source": "benhvienthucuc.vn",
        "sourceUrl": url,
        "doctorName": clean_name,
        "academicTitleCode": academic_code,
        "degreeCode": degree_code,
        "academicTitleLabel": title_label,
        "clinicalTier": infer_clinical_tier(exp_years, academic_code, degree_code),
        "specialty": specialty,
        "specialtyCodes": map_specialties(specialty),
        "experienceYears": exp_years,
        "bio": bio,
        "avatarUrl": avatar,
        "workplace": "Bệnh viện Đa khoa Quốc tế Thu Cúc TCI",
    }


async def main():
    browser_cfg = BrowserConfig(headless=True)
    run_cfg = CrawlerRunConfig(page_timeout=30000, remove_overlay_elements=True)

    facilities: list[dict[str, Any]] = []
    doctors: list[dict[str, Any]] = []

    async with AsyncWebCrawler(config=browser_cfg) as crawler:
        # 1. Cào cơ sở y tế đa dạng từ 4 hệ thống
        res_vm_fac = await crawler.arun("https://www.vinmec.com/vie/co-so-y-te/", config=run_cfg)
        if res_vm_fac.success:
            facilities.extend(extract_vinmec_facilities(res_vm_fac.html))

        res_ta_fac = await crawler.arun("https://tamanhhospital.vn/lien-he/", config=run_cfg)
        if res_ta_fac.success:
            facilities.extend(extract_tamanh_facilities(res_ta_fac.html))

        # Phương Đông
        res_pd_fac = await crawler.arun("https://benhvienphuongdong.vn/lien-he/", config=run_cfg)
        pd_img = ""
        if res_pd_fac.success:
            soup_pd = BeautifulSoup(res_pd_fac.html, "html.parser")
            for img in soup_pd.select("img"):
                src = img.get("data-src") or img.get("src") or ""
                if "uploads" in src and "logo" not in src.lower() and "icon" not in src.lower():
                    pd_img = src if src.startswith("http") else "https://benhvienphuongdong.vn" + src
                    break
        facilities.append({
            "source": "benhvienphuongdong.vn",
            "sourceUrl": "https://benhvienphuongdong.vn/lien-he/",
            "facilityName": "Bệnh viện Đa khoa Phương Đông",
            "address": "Số 9, Phố Viên, Phường Đông Ngạc, TP. Hà Nội, Việt Nam",
            "hotline": "+8419001806",
            "facilityTierCode": "CLINIC_PREMIUM",
            "avatarUrl": pd_img or "https://benhvienphuongdong.vn/public/uploads/doi-ngu-bac-si/bs-nguyen-trung-chinh_4.png",
        })

        # Thu Cúc TCI
        res_tc_fac = await crawler.arun("https://benhvienthucuc.vn/co-so-vat-chat/", config=run_cfg)
        tc_img = get_og_image(BeautifulSoup(res_tc_fac.html, "html.parser")) if res_tc_fac.success else ""
        facilities.append({
            "source": "benhvienthucuc.vn",
            "sourceUrl": "https://benhvienthucuc.vn/co-so-vat-chat/",
            "facilityName": "Bệnh viện Đa khoa Quốc tế Thu Cúc TCI",
            "address": "286 Thụy Khuê, Phường Tây Hồ, TP. Hà Nội, Việt Nam",
            "hotline": "+841900558892",
            "facilityTierCode": "CLINIC_PREMIUM",
            "avatarUrl": tc_img or "https://benhvienthucuc.vn/wp-content/uploads/2016/03/Anh-2-2.jpg",
        })

        for idx, fac in enumerate(facilities, 1):
            fac["id"] = str(uuid.uuid4())
            fac["userId"] = str(uuid.uuid4())
            fac["email"] = f"facility_{idx}@famidoc.vn"
            fac["phone"] = fac["hotline"]
            fac["licenseNumber"] = f"BYT-GPHD-{idx:04d}"
            fac["taxCode"] = f"0106{idx:06d}"

        # 2. Thu thập danh sách link bác sĩ từ cả 4 hệ thống
        vm_links: list[str] = []
        res_vm = await crawler.arun("https://www.vinmec.com/vie/chuyen-gia-y-te/", config=run_cfg)
        if res_vm.success:
            for l in res_vm.links.get("internal", []):
                href = l.get("href", "")
                if "/vie/chuyen-gia-y-te/" in href and "/page_" not in href and href.rstrip("/") != "https://www.vinmec.com/vie/chuyen-gia-y-te":
                    if href not in vm_links:
                        vm_links.append(href)

        ta_links: list[str] = []
        ta_card_avatars: dict[str, str] = {}
        res_ta = await crawler.arun("https://tamanhhospital.vn/chuyen-gia/", config=run_cfg)
        if res_ta.success:
            soup_ta = BeautifulSoup(res_ta.html, "html.parser")
            for a in soup_ta.select('a[href*="/chuyen-gia/"]'):
                href = a.get("href", "")
                if "/chuyen-gia/" in href and "/page/" not in href and "?" not in href and href.rstrip("/") != "https://tamanhhospital.vn/chuyen-gia":
                    if href not in ta_links:
                        ta_links.append(href)
                    img = a.select_one("img")
                    if img:
                        src = img.get("data-src") or img.get("src") or ""
                        if src and not any(b in src.lower() for b in ("logo", "i-", "icon")):
                            ta_card_avatars[href.rstrip("/")] = src

        pd_links: list[str] = []
        res_pd = await crawler.arun("https://benhvienphuongdong.vn/doi-ngu-bac-si/", config=run_cfg)
        if res_pd.success:
            for l in res_pd.links.get("internal", []):
                href = l.get("href", "")
                if "/doi-ngu-bac-si/" in href and href.rstrip("/") != "https://benhvienphuongdong.vn/doi-ngu-bac-si" and "/page/" not in href:
                    if href not in pd_links:
                        pd_links.append(href)

        tc_links: list[str] = []
        res_tc = await crawler.arun("https://benhvienthucuc.vn/doi-ngu-bac-si/", config=run_cfg)
        if res_tc.success:
            for l in res_tc.links.get("internal", []):
                href = l.get("href", "")
                if "/doi-ngu-bac-si/" in href and len(href) > 45:
                    full = href if href.startswith("http") else "https://benhvienthucuc.vn" + href
                    if full not in tc_links:
                        tc_links.append(full)

        print(f"Facilities: {len(facilities)} | Links -> Vinmec={len(vm_links)}, TamAnh={len(ta_links)}, PhuongDong={len(pd_links)}, ThuCuc={len(tc_links)}")

        # Cào 8 bác sĩ mỗi hệ thống = 32 bác sĩ thật đa dạng
        for url in vm_links[:8]:
            r = await crawler.arun(url, config=run_cfg)
            if r.success:
                d = extract_vinmec_doctor_detail(r.html, url)
                if d:
                    doctors.append(d)

        for url in ta_links[:8]:
            r = await crawler.arun(url, config=run_cfg)
            if r.success:
                d = extract_tamanh_doctor_detail(r.html, url, ta_card_avatars)
                if d:
                    doctors.append(d)

        for url in pd_links[:8]:
            r = await crawler.arun(url, config=run_cfg)
            if r.success:
                d = extract_phuongdong_doctor_detail(r.html, url)
                if d:
                    doctors.append(d)

        for url in tc_links[:8]:
            r = await crawler.arun(url, config=run_cfg)
            if r.success:
                d = extract_thucuc_doctor_detail(r.html, url)
                if d:
                    doctors.append(d)

    # Gán facilityId & kiểm tra HTTP 200 cho ảnh
    def match_facility(workplace: str, source: str) -> dict[str, Any]:
        wp_low = workplace.lower()
        for f in facilities:
            fn = f["facilityName"].lower()
            if any(tok in wp_low for tok in ("times city", "central park", "đà nẵng", "nha trang", "tâm anh hà nội", "tâm anh tp", "quận 8", "phương đông", "thu cúc") if tok in fn):
                return f
        for f in facilities:
            if f["source"] == source:
                return f
        return facilities[0]

    for idx, doc in enumerate(doctors, 1):
        fac = match_facility(doc["workplace"], doc["source"])
        doc["id"] = str(uuid.uuid4())
        doc["userId"] = str(uuid.uuid4())
        doc["facilityId"] = fac["id"]
        doc["facilityName"] = fac["facilityName"]
        doc["email"] = f"doctor_{idx}@famidoc.vn"
        doc["phone"] = f"+84912000{idx:03d}"
        doc["cchnNumber"] = f"00{idx:04d}/BYT-CCHN"
        doc["avatarValid"] = is_valid_image_url(doc.get("avatarUrl"))

    for fac in facilities:
        fac["avatarValid"] = is_valid_image_url(fac.get("avatarUrl"))

    out_path = Path(__file__).resolve().parent.parent / "data" / "normalized" / "real-crawled-dataset.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "metadata": {
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "sources": [
                "https://www.vinmec.com",
                "https://tamanhhospital.vn",
                "https://benhvienphuongdong.vn",
                "https://benhvienthucuc.vn",
            ],
            "totalFacilities": len(facilities),
            "totalDoctors": len(doctors),
        },
        "facilities": facilities,
        "doctors": doctors,
    }
    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"SAVED {len(facilities)} facilities & {len(doctors)} doctors -> {out_path}")


if __name__ == "__main__":
    asyncio.run(main())
