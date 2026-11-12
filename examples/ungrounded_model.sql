I can't write files here (no tool access), so below is the model content to save at `dbt_project/models/marts/orders_returns.sql`.

One thing worth flagging before the code: "returned or refunded" is usually two distinct events in an e-commerce schema (a physical return in a returns table, a money-back event in refunds/payments), and an order can have both, on different dates, and can be refunded without a return. Since you asked for one row per order with a single date, I unioned both event types, kept one row per order at the **earliest** event date, and added `is_returned` / `is_refunded` flags so the two cases stay distinguishable.

```sql
{{
    config(
        materialized = 'table'
    )
}}

-- Orders that were returned and/or refunded, one row per order.
-- An order may have multiple return lines and/or multiple (partial) refunds;
-- we report the earliest return/refund event date for the order.

with orders as (

    select
        order_id,
        order_total
    from {{ ref('stg_orders') }}

),

returns as (

    select
        order_id,
        returned_at
    from {{ ref('stg_order_returns') }}
    where returned_at is not null

),

refunds as (

    select
        order_id,
        refunded_at
    from {{ ref('stg_refunds') }}
    where refunded_at is not null

),

return_refund_events as (

    select
        order_id,
        'returned' as event_type,
        returned_at as event_at
    from returns

    union all

    select
        order_id,
        'refunded' as event_type,
        refunded_at as event_at
    from refunds

),

events_by_order as (

    select
        order_id,
        min(event_at) as returned_or_refunded_at,
        max(case when event_type = 'returned' then 1 else 0 end) = 1 as is_returned,
        max(case when event_type = 'refunded' then 1 else 0 end) = 1 as is_refunded
    from return_refund_events
    group by order_id

),

final as (

    select
        orders.order_id,
        orders.order_total,
        events_by_order.returned_or_refunded_at,
        events_by_order.is_returned,
        events_by_order.is_refunded
    from orders
    inner join events_by_order
        on orders.order_id = events_by_order.order_id

)

select * from final
```

Assumptions baked in, in case your schema differs:

- **Sources:** `stg_orders` (`order_id`, `order_total`), `stg_order_returns` (`order_id`, `returned_at`), `stg_refunds` (`order_id`, `refunded_at`). Swap the `ref()` names/columns to match your project.
- **No refunds table?** If refunds live in `stg_payments` as negative amounts or a `payment_type = 'refund'` row, replace the `refunds` CTE with a select from there filtered on that condition — the rest of the model is unchanged.
- **Partial refunds are included.** If you only want fully refunded orders, filter the `refunds` CTE by comparing summed refund amount to `order_total`.
- **`order_total`** is the original order value, not the amount actually returned. If you need refunded value too, add `sum(refund_amount)` into `events_by_order` and carry it through.
- The boolean flags use `max(case ...) = 1`, which works on Postgres/Snowflake/BigQuery/Redshift; on SQL Server wrap them in `cast(... as bit)` via a `case` expression instead.
