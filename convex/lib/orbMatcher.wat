;; Two nearest neighbours by 256-bit Hamming distance, with a ratio test. No imports, no SIMD.
;; Memory: 1,000 query descriptors at 0, 1,000 reference descriptors at 32000, then 1,000 result
;; triples of i32 (query row, reference row, distance) at 64000.
(module
  (memory (export "memory") 2 2)
  (func (export "match") (param $queryCount i32) (param $refCount i32) (param $ratio f64) (param $maxDistance i32) (result i32)
    (local $query i32) (local $ref i32) (local $refEnd i32) (local $out i32)
    (local $distance i32) (local $best i32) (local $second i32) (local $bestRef i32)
    (local $q0 i64) (local $q1 i64) (local $q2 i64) (local $q3 i64)
    (if (i32.or (i32.gt_u (local.get $queryCount) (i32.const 1000)) (i32.gt_u (local.get $refCount) (i32.const 1000)))
      (then (unreachable)))
    (local.set $out (i32.const 64000))
    (local.set $refEnd (i32.add (i32.const 32000) (i32.shl (local.get $refCount) (i32.const 5))))
    (local.set $queryCount (i32.shl (local.get $queryCount) (i32.const 5)))
    (block $done
      (loop $queries
        (br_if $done (i32.ge_u (local.get $query) (local.get $queryCount)))
        (local.set $q0 (i64.load (local.get $query)))
        (local.set $q1 (i64.load offset=8 (local.get $query)))
        (local.set $q2 (i64.load offset=16 (local.get $query)))
        (local.set $q3 (i64.load offset=24 (local.get $query)))
        (local.set $best (i32.const 257))
        (local.set $second (i32.const 257))
        (local.set $bestRef (i32.const -1))
        (local.set $ref (i32.const 32000))
        (block $scanned
          (loop $refs
            (br_if $scanned (i32.ge_u (local.get $ref) (local.get $refEnd)))
            (local.set $distance (i32.wrap_i64 (i64.add
              (i64.add
                (i64.popcnt (i64.xor (local.get $q0) (i64.load (local.get $ref))))
                (i64.popcnt (i64.xor (local.get $q1) (i64.load offset=8 (local.get $ref)))))
              (i64.add
                (i64.popcnt (i64.xor (local.get $q2) (i64.load offset=16 (local.get $ref))))
                (i64.popcnt (i64.xor (local.get $q3) (i64.load offset=24 (local.get $ref))))))))
            (if (i32.lt_u (local.get $distance) (local.get $second))
              (then
                (if (i32.lt_u (local.get $distance) (local.get $best))
                  (then
                    (local.set $second (local.get $best))
                    (local.set $best (local.get $distance))
                    (local.set $bestRef (local.get $ref)))
                  (else (local.set $second (local.get $distance))))))
            (local.set $ref (i32.add (local.get $ref) (i32.const 32)))
            (br $refs)))
        ;; With no references both distances stay at 257, so a maxDistance up to 256 rejects the row.
        (if (i32.and
              (i32.le_s (local.get $best) (local.get $maxDistance))
              (f64.lt (f64.convert_i32_u (local.get $best)) (f64.mul (local.get $ratio) (f64.convert_i32_u (local.get $second)))))
          (then
            (i32.store (local.get $out) (i32.shr_u (local.get $query) (i32.const 5)))
            (i32.store offset=4 (local.get $out) (i32.shr_u (i32.sub (local.get $bestRef) (i32.const 32000)) (i32.const 5)))
            (i32.store offset=8 (local.get $out) (local.get $best))
            (local.set $out (i32.add (local.get $out) (i32.const 12)))))
        (local.set $query (i32.add (local.get $query) (i32.const 32)))
        (br $queries)))
    (i32.div_u (i32.sub (local.get $out) (i32.const 64000)) (i32.const 12))))
