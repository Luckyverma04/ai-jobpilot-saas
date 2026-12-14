import JSZip from 'jszip';
export const sample = {
  basics: { fullName: 'Example Applicant', location: 'London' },
  skills: [{ name: 'TypeScript' }],
  experience: [],
  education: [],
  projects: [],
  certifications: [],
  totalYearsExperience: null,
};
export async function docx() {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    'word/document.xml',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Example Applicant London TypeScript</w:t></w:r></w:p></w:body></w:document>',
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}
