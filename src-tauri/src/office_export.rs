use crate::system_ocr::OcrLine;
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

fn xml_escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

pub fn cluster_ocr_table(lines: &[OcrLine]) -> Vec<Vec<String>> {
    let mut sorted: Vec<&OcrLine> = lines
        .iter()
        .filter(|l| !l.text.trim().is_empty())
        .collect();
    if sorted.is_empty() {
        return Vec::new();
    }
    sorted.sort_by(|a, b| {
        a.y.partial_cmp(&b.y)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.x.partial_cmp(&b.x).unwrap_or(std::cmp::Ordering::Equal))
    });

    let mut rows: Vec<Vec<&OcrLine>> = Vec::new();
    for line in sorted {
        let mid_y = line.y + line.height * 0.5;
        let placed = rows.iter_mut().find(|row| {
            let avg_top = row.iter().map(|r| r.y).sum::<f64>() / row.len() as f64;
            let avg_h = row.iter().map(|r| r.height.max(1.0)).sum::<f64>() / row.len() as f64;
            mid_y >= avg_top - avg_h * 0.35 && mid_y <= avg_top + avg_h * 1.35
        });
        if let Some(row) = placed {
            row.push(line);
        } else {
            rows.push(vec![line]);
        }
    }

    rows.into_iter()
        .map(|mut row| {
            row.sort_by(|a, b| a.x.partial_cmp(&b.x).unwrap_or(std::cmp::Ordering::Equal));
            row.into_iter().map(|item| item.text.trim().to_string()).collect()
        })
        .collect()
}

pub fn parse_text_table(text: &str) -> Vec<Vec<String>> {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(|line| {
            if line.contains('\t') {
                line.split('\t').map(|c| c.trim().to_string()).collect()
            } else if line.contains('|') {
                line.trim_matches('|')
                    .split('|')
                    .map(|c| c.trim().to_string())
                    .collect()
            } else {
                line.split("  ")
                    .map(str::trim)
                    .filter(|c| !c.is_empty())
                    .map(str::to_string)
                    .collect()
            }
        })
        .collect()
}

fn col_name(mut index: usize) -> String {
    let mut chars = Vec::new();
    loop {
        chars.push((b'A' + (index % 26) as u8) as char);
        if index < 26 {
            break;
        }
        index = index / 26 - 1;
    }
    chars.into_iter().rev().collect()
}

pub fn build_docx_bytes(title: &str, paragraphs: &[String]) -> Result<Vec<u8>, String> {
    let mut buffer = Cursor::new(Vec::new());
    let mut zip = ZipWriter::new(&mut buffer);
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    let content_types = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>"#;

    let rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#;

    let mut body = String::new();
    if !title.trim().is_empty() {
        body.push_str(&format!(
            "<w:p><w:r><w:rPr><w:b/><w:sz w:val=\"32\"/></w:rPr><w:t xml:space=\"preserve\">{}</w:t></w:r></w:p>",
            xml_escape(title.trim())
        ));
    }
    for para in paragraphs {
        body.push_str(&format!(
            "<w:p><w:r><w:t xml:space=\"preserve\">{}</w:t></w:r></w:p>",
            xml_escape(para)
        ));
    }
    let document_xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>{body}<w:sectPr/></w:body>
</w:document>"#
    );

    zip.start_file("[Content_Types].xml", opts).map_err(|e| e.to_string())?;
    zip.write_all(content_types.as_bytes()).map_err(|e| e.to_string())?;
    zip.start_file("_rels/.rels", opts).map_err(|e| e.to_string())?;
    zip.write_all(rels.as_bytes()).map_err(|e| e.to_string())?;
    zip.start_file("word/document.xml", opts).map_err(|e| e.to_string())?;
    zip.write_all(document_xml.as_bytes()).map_err(|e| e.to_string())?;
    zip.finish().map_err(|e| e.to_string())?;
    Ok(buffer.into_inner())
}

pub fn build_xlsx_bytes(rows: &[Vec<String>]) -> Result<Vec<u8>, String> {
    let mut buffer = Cursor::new(Vec::new());
    let mut zip = ZipWriter::new(&mut buffer);
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    let content_types = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>"#;

    let rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"#;

    let workbook = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Snapshoot" sheetId="1" r:id="rId1"/></sheets>
</workbook>"#;

    let workbook_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>"#;

    let mut sheet_rows = String::new();
    for (r_idx, row) in rows.iter().enumerate() {
        let r_num = r_idx + 1;
        sheet_rows.push_str(&format!("<row r=\"{r_num}\">"));
        for (c_idx, cell) in row.iter().enumerate() {
            let cell_ref = format!("{}{}", col_name(c_idx), r_num);
            sheet_rows.push_str(&format!(
                "<c r=\"{cell_ref}\" t=\"inlineStr\"><is><t xml:space=\"preserve\">{}</t></is></c>",
                xml_escape(cell)
            ));
        }
        sheet_rows.push_str("</row>");
    }

    let sheet_xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>{sheet_rows}</sheetData>
</worksheet>"#
    );

    zip.start_file("[Content_Types].xml", opts).map_err(|e| e.to_string())?;
    zip.write_all(content_types.as_bytes()).map_err(|e| e.to_string())?;
    zip.start_file("_rels/.rels", opts).map_err(|e| e.to_string())?;
    zip.write_all(rels.as_bytes()).map_err(|e| e.to_string())?;
    zip.start_file("xl/workbook.xml", opts).map_err(|e| e.to_string())?;
    zip.write_all(workbook.as_bytes()).map_err(|e| e.to_string())?;
    zip.start_file("xl/_rels/workbook.xml.rels", opts).map_err(|e| e.to_string())?;
    zip.write_all(workbook_rels.as_bytes()).map_err(|e| e.to_string())?;
    zip.start_file("xl/worksheets/sheet1.xml", opts).map_err(|e| e.to_string())?;
    zip.write_all(sheet_xml.as_bytes()).map_err(|e| e.to_string())?;
    zip.finish().map_err(|e| e.to_string())?;
    Ok(buffer.into_inner())
}

#[tauri::command]
pub fn export_ocr_docx(path: String, title: Option<String>, text: String) -> Result<(), String> {
    let paragraphs: Vec<String> = text.lines().map(str::to_string).collect();
    let bytes = build_docx_bytes(title.as_deref().unwrap_or(""), &paragraphs)?;
    let mut dest = std::path::PathBuf::from(path);
    if dest.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).as_deref() != Some("docx") {
        dest.set_extension("docx");
    }
    std::fs::write(dest, bytes).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn export_ocr_xlsx(
    path: String,
    text: String,
    lines: Option<Vec<OcrLine>>,
) -> Result<(), String> {
    let rows = match lines {
        Some(ref items) if !items.is_empty() => cluster_ocr_table(items),
        _ => parse_text_table(&text),
    };
    let bytes = build_xlsx_bytes(&rows)?;
    let mut dest = std::path::PathBuf::from(path);
    if dest.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).as_deref() != Some("xlsx") {
        dest.set_extension("xlsx");
    }
    std::fs::write(dest, bytes).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn cluster_ocr_table_groups_3x3_grid_by_row_and_column() {
        let lines = vec![
            OcrLine { text: "B1".into(), x: 120.0, y: 12.0, width: 40.0, height: 20.0, confidence: 1.0 },
            OcrLine { text: "A1".into(), x: 10.0, y: 10.0, width: 40.0, height: 20.0, confidence: 1.0 },
            OcrLine { text: "C1".into(), x: 240.0, y: 11.0, width: 40.0, height: 20.0, confidence: 1.0 },
            OcrLine { text: "A2".into(), x: 12.0, y: 50.0, width: 40.0, height: 20.0, confidence: 1.0 },
            OcrLine { text: "B2".into(), x: 122.0, y: 51.0, width: 40.0, height: 20.0, confidence: 1.0 },
            OcrLine { text: "C2".into(), x: 242.0, y: 49.0, width: 40.0, height: 20.0, confidence: 1.0 },
        ];
        assert_eq!(
            cluster_ocr_table(&lines),
            vec![
                vec!["A1".to_string(), "B1".to_string(), "C1".to_string()],
                vec!["A2".to_string(), "B2".to_string(), "C2".to_string()],
            ]
        );
    }

    #[test]
    fn build_docx_and_xlsx_produce_valid_ooxml_archives() {
        let docx = build_docx_bytes("Report <1>", &["Line & 1".into(), "Line 2".into()]).unwrap();
        let mut archive = zip::ZipArchive::new(Cursor::new(docx)).unwrap();
        let mut doc_xml = String::new();
        archive.by_name("word/document.xml").unwrap().read_to_string(&mut doc_xml).unwrap();
        assert!(doc_xml.contains("Report &lt;1&gt;"));
        assert!(doc_xml.contains("Line &amp; 1"));

        let xlsx = build_xlsx_bytes(&[
            vec!["Name".into(), "Value".into()],
            vec!["A&B".into(), "42".into()],
        ])
        .unwrap();
        let mut x_archive = zip::ZipArchive::new(Cursor::new(xlsx)).unwrap();
        let mut sheet_xml = String::new();
        x_archive
            .by_name("xl/worksheets/sheet1.xml")
            .unwrap()
            .read_to_string(&mut sheet_xml)
            .unwrap();
        assert!(sheet_xml.contains("r=\"A1\""));
        assert!(sheet_xml.contains("A&amp;B"));
        assert!(sheet_xml.contains("r=\"B2\""));
    }
}
