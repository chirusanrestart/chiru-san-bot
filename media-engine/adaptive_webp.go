package main

// adaptiveWebPQualities returns descending quality attempts while preserving
// the caller's requested quality as the first attempt. CPU and Go parallelism
// settings are deliberately not modified here.
func adaptiveWebPQualities(requested int) []int {
	if requested < 1 {
		requested = 1
	}
	if requested > 100 {
		requested = 100
	}

	qualities := []int{requested}
	for quality := requested - 10; quality >= 25; quality -= 10 {
		qualities = append(qualities, quality)
	}
	if qualities[len(qualities)-1] != 25 && requested > 25 {
		qualities = append(qualities, 25)
	}
	return qualities
}
