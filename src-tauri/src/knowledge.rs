use std::collections::HashMap;

// Compare line occurrences, so paragraph moves don't mask edits or mark every following line.
fn missing(a: &str, b: &str) -> Vec<usize> {
    let mut counts = HashMap::new();
    for line in b.lines() {
        *counts.entry(line.trim()).or_insert(0usize) += 1;
    }
    a.lines()
        .enumerate()
        .filter_map(|(i, line)| match counts.get_mut(line.trim()) {
            Some(n) if *n > 0 => {
                *n -= 1;
                None
            }
            _ => Some(i + 1),
        })
        .collect()
}

#[tauri::command]
pub fn knowledge_changed_lines(before: String, after: String) -> [Vec<usize>; 2] {
    [missing(&before, &after), missing(&after, &before)]
}

#[test]
fn duplicate_and_move() {
    assert_eq!(
        knowledge_changed_lines("갑\n을\n갑".into(), "을\n갑\n병".into()),
        [vec![3], vec![3]]
    );
}
