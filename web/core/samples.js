// Rows from the three sample transcripts, without names or university IDs, plus one with deliberate errors.
const rows = (text) => text.trim().split('\n').map((l) => { const [term, code, credits, grade] = l.trim().split(/\s+/); return { term, code, credits: Number(credits), grade, name: '' }; });

const S1001 = rows(`
2024-1 1910011100 3 B
2024-1 1910011101 1 A-
2024-1 121601101 3 B+
2024-1 121602101 3 B
2024-1 110101152 3 B-
2024-1 110108101 3 C
2024-2 1910011110 3 B
2024-2 1910011111 1 A
2024-2 1910011123 3 C+
2024-2 110101102 3 F
2024-2 110108103 3 B
2025-1 1714041118 3 A
2025-1 110101102 3 C
2025-1 1910011250 3 C+
2025-1 151003260 3 B+
2025-1 1701081136 3 W
2026-1 1714041117 3 A-
2026-1 1910011240 3 C
2026-1 1910011351 3 B-
2026-1 1910011460 3 B`);

const S1002 = rows(`
2023-1 1910011100 3 A
2023-1 1910011101 1 A
2023-1 121601101 3 A-
2023-1 121602101 3 B+
2023-1 110101152 3 A-
2023-1 110108101 3 B+
2023-2 1910011110 3 A-
2023-2 1910011111 1 A
2023-2 1910011123 3 B+
2023-2 110101102 3 B
2023-2 110108103 3 A-
2024-1 1910011250 3 A-
2024-1 1910011212 3 B+
2024-1 1910011213 1 A
2024-1 151003260 3 A-
2024-1 1714041118 3 A
2024-2 151002240 3 A-
2024-2 151002241 1 A
2024-2 1910011240 3 B
2024-2 110101241 3 B+
2024-2 110408240 3 B
2025-1 1910011351 3 B
2025-1 1910011460 3 A-
2025-1 1910011320 3 B+
2025-1 1714041117 3 A
2026-1 110408343 3 B
2026-1 110101408 3 B-
2026-1 1910011431 3 B+
2026-1 1910011423 3 B`);

const S1003 = rows(`
2024-2 1910011100 3 C
2024-2 1910011101 1 B-
2024-2 121601101 3 C
2024-2 121602101 3 C-
2024-2 110101152 3 D+
2025-1 1910011110 3 D
2025-1 1910011111 1 C+
2025-1 110108101 3 F
2025-1 1714041118 3 B
2025-2 1910011123 3 D+
2025-2 110108103 3 F
2025-2 1714041117 3 B-
2026-1 1910011250 3 F
2026-1 151003260 3 C-`);

const broken = S1001.map((r) => ({ ...r }));
Object.assign(broken[7], { code: '19100111' });                        // cut-off code
Object.assign(broken[10], { grade: 'B*' });                            // unreadable grade
Object.assign(broken[14], { code: '151003269', name: 'مبادئ هندسة البرمجيات' }); // wrong digit
broken.push({ term: '2026-1', code: '1910011460', credits: 3, grade: 'C+', name: '' }); // second grade, same term

export const SAMPLES = {
  regular: { rows: S1001, stated: { gpa: 2.87, hours: 50, major: 'CS' } },
  strong: { rows: S1002, stated: { gpa: 3.45, hours: 79, major: 'CS' } },
  probation: { rows: S1003, stated: { gpa: 1.45, hours: 29, major: 'CS' } },
  errors: { rows: broken, stated: { gpa: 2.87, hours: 50, major: 'CS' } },
};
