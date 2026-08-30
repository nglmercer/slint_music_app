/// Return a shuffled copy using the Fisher-Yates algorithm.
pub fn fisher_yates<T: Clone>(values: &[T], mut random: impl FnMut() -> f64) -> Vec<T> {
    let mut result = values.to_vec();

    for index in (1..result.len()).rev() {
        let random_value = random();
        let normalized = if random_value.is_finite() {
            random_value.clamp(0.0, 0.999_999_999)
        } else {
            0.5
        };
        let swap_index = (normalized * (index + 1) as f64).floor() as usize;
        result.swap(index, swap_index);
    }

    result
}

/// Build an upcoming shuffle queue without putting the current track first.
pub fn create_shuffle_queue(
    track_count: usize,
    current_index: usize,
    random: impl FnMut() -> f64,
) -> Vec<usize> {
    let indices: Vec<usize> = (0..track_count)
        .filter(|index| *index != current_index)
        .collect();
    fisher_yates(&indices, random)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uses_fisher_yates() {
        let shuffled = fisher_yates(&[0, 1, 2, 3, 4], || 0.0);
        assert_ne!(shuffled, vec![0, 1, 2, 3, 4]);
        let mut sorted = shuffled.clone();
        sorted.sort_unstable();
        assert_eq!(sorted, vec![0, 1, 2, 3, 4]);
    }

    #[test]
    fn excludes_current_track() {
        let queue = create_shuffle_queue(5, 2, || 0.0);
        assert!(!queue.contains(&2));
        let mut sorted = queue.clone();
        sorted.sort_unstable();
        assert_eq!(sorted, vec![0, 1, 3, 4]);
    }

    #[test]
    fn handles_empty_and_single_track_playlists() {
        assert!(create_shuffle_queue(0, 0, || 0.0).is_empty());
        assert!(create_shuffle_queue(1, 0, || 0.0).is_empty());
    }
}
